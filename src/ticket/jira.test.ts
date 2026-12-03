import { describe, expect, it } from "vitest";
import type { Runner } from "../util/exec.js";
import { adfToText, findTicket, ticketKeyCandidates } from "./jira.js";

const meta = (headRef: string, title = "", description = "") => ({ headRef, title, description });

describe("ticketKeyCandidates", () => {
  it("prefers the branch name, then title, then description", () => {
    expect(
      ticketKeyCandidates(meta("feature/ies-20962-checkin", "IES-20962 Checkin, see ABC-1", "Relates to DEF-77")),
    ).toEqual(["IES-20962", "ABC-1", "DEF-77"]);
  });

  it("ignores lower-case look-alikes outside the branch name", () => {
    expect(ticketKeyCandidates(meta("main", "Fix utf-8 parsing", "use iso-8601"))).toEqual([]);
  });

  it("needs a project key of two characters or more", () => {
    expect(ticketKeyCandidates(meta("a-1", "B-2"))).toEqual([]);
  });

  it("caps the number of candidates", () => {
    expect(ticketKeyCandidates(meta("", "AB-1 AB-2 AB-3 AB-4"))).toHaveLength(3);
  });
});

describe("adfToText", () => {
  it("turns paragraphs, lists, breaks, mentions and links into plain text", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", content: [{ type: "text", text: "Akzeptanzkriterien" }] },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Show a dialog" }] },
                {
                  type: "bulletList",
                  content: [
                    { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Cancel goes back" }] }] },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Ask " },
            { type: "mention", attrs: { text: "@PO" } },
            { type: "hardBreak" },
            { type: "inlineCard", attrs: { url: "https://figma.com/x" } },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toBe(
      "Akzeptanzkriterien\n- Show a dialog\n  - Cancel goes back\nAsk @PO\nhttps://figma.com/x\n",
    );
  });

  it("passes plain strings through and ignores junk", () => {
    expect(adfToText("plain")).toBe("plain");
    expect(adfToText(null)).toBe("");
  });
});

describe("findTicket", () => {
  const issue = (key: string, fields: Record<string, unknown>) => JSON.stringify({ key, fields });

  function fakeAcli(issues: Record<string, string>, auth = "✓ Authenticated\n  Site: acme.atlassian.net\n"): Runner {
    return async (cmd, args) => {
      expect(cmd).toBe("acli");
      if (args.join(" ") === "jira auth status") return { stdout: auth, stderr: "" };
      const key = args[3]!;
      if (!issues[key]) throw new Error(`not found: ${key}`);
      return { stdout: issues[key]!, stderr: "" };
    };
  }

  it("loads the subtask with its parent story and sibling subtasks", async () => {
    const run = fakeAcli({
      "IES-2": issue("IES-2", {
        summary: "KMP: Checkin",
        issuetype: { name: "Task" },
        status: { name: "To Do" },
        description: null,
        parent: { key: "IES-1" },
      }),
      "IES-1": issue("IES-1", {
        summary: "Checkin",
        issuetype: { name: "Story" },
        status: { name: "Accepted" },
        description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "AC1" }] }] },
        subtasks: [
          { key: "IES-2", fields: { summary: "KMP: Checkin", status: { name: "To Do" } } },
          { key: "IES-3", fields: { summary: "Android: Checkin", status: { name: "To Do" } } },
        ],
      }),
    });
    const ticket = await findTicket(meta("feature/IES-2-checkin"), run);
    expect(ticket).toMatchObject({
      key: "IES-2",
      summary: "KMP: Checkin",
      url: "https://acme.atlassian.net/browse/IES-2",
      parent: {
        key: "IES-1",
        description: "AC1",
        subtasks: [
          { key: "IES-2", summary: "KMP: Checkin", status: "To Do" },
          { key: "IES-3", summary: "Android: Checkin", status: "To Do" },
        ],
      },
    });
  });

  it("skips keys that aren't tickets", async () => {
    const run = fakeAcli({ "IES-5": issue("IES-5", { summary: "Real" }) });
    const ticket = await findTicket(meta("main", "", "Uses ISO-8601, closes IES-5"), run);
    expect(ticket?.key).toBe("IES-5");
  });

  it("returns null without asking acli when nothing looks like a ticket", async () => {
    const run: Runner = async () => {
      throw new Error("should not run");
    };
    expect(await findTicket(meta("main", "Fix typo"), run)).toBeNull();
  });

  it("returns null when acli is missing or logged out", async () => {
    const missing: Runner = async () => {
      throw new Error("Command not found: acli");
    };
    expect(await findTicket(meta("IES-1"), missing)).toBeNull();
    expect(await findTicket(meta("IES-1"), fakeAcli({}, "✗ Not authenticated"))).toBeNull();
  });
});
