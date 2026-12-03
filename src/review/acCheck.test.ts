import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { Ticket } from "../ticket/jira.js";
import type { Runner } from "../util/exec.js";
import { acCheck, parseAcCheck } from "./acCheck.js";

const DIFF = `diff --git a/a.kt b/a.kt
--- a/a.kt
+++ b/a.kt
@@ -1,2 +1,3 @@
 fun a() {}
+fun checkin() {}
 fun b() {}
`;

const TICKET: Ticket = { key: "IES-2", type: "Task", summary: "KMP: Checkin", status: "To Do", description: "" };

describe("parseAcCheck", () => {
  const files = parseUnifiedDiff(DIFF).files;

  it("keeps valid criteria, anchors evidence and drops malformed ones", () => {
    const check = parseAcCheck(
      {
        scope: "KMP only",
        summary: "1 met, 1 later",
        criteria: [
          { id: "AC1", text: "Checkin logic", status: "met", note: "checkin()", path: "a.kt", line: 2 },
          { text: "Dialog", status: "later", note: "Android: IES-3", path: "a.kt", line: 99 },
          { text: "Bad status", status: "done", note: "" },
          { status: "met" },
        ],
      },
      TICKET,
      files,
    );
    expect(check.scope).toBe("KMP only");
    expect(check.criteria).toEqual([
      { id: "AC1", text: "Checkin logic", status: "met", note: "checkin()", path: "a.kt", line: 2, anchored: true },
      { text: "Dialog", status: "later", note: "Android: IES-3", path: "a.kt", line: 99, anchored: false },
    ]);
  });

  it("keeps short AC numbers, drops ones that are really sentences", () => {
    const check = parseAcCheck(
      {
        criteria: [
          { id: 3, text: "a", status: "met" },
          { id: " AK 2.1 ", text: "b", status: "met" },
          { id: "Wenn der User eincheckt", text: "c", status: "met" },
        ],
      },
      TICKET,
      files,
    );
    expect(check.criteria.map((c) => c.id)).toEqual(["3", "AK 2.1", undefined]);
  });

  it("falls back to a tally, or says there are no criteria", () => {
    const tallied = parseAcCheck(
      { criteria: [{ text: "x", status: "met" }, { text: "y", status: "missing" }] },
      TICKET,
      files,
    );
    expect(tallied.summary).toBe("1 met, 1 missing");
    expect(parseAcCheck({}, TICKET, files).summary).toBe("No acceptance criteria found in the ticket.");
  });
});

describe("acCheck", () => {
  const files = parseUnifiedDiff(DIFF).files;

  it("returns null without calling Claude when the PR names no ticket", async () => {
    const run: Runner = async (cmd) => {
      throw new Error(`should not run ${cmd}`);
    };
    expect(await acCheck({ headRef: "main", title: "Fix", description: "" }, DIFF, files, undefined, undefined, run)).toBeNull();
  });

  it("hands the ticket to a tool-less Claude call", async () => {
    let prompt = "";
    let claudeArgs: string[] = [];
    const run: Runner = async (cmd, args, input) => {
      if (cmd === "acli") {
        if (args[2] === "status") return { stdout: "✓ Authenticated\n  Site: acme.atlassian.net", stderr: "" };
        return {
          stdout: JSON.stringify({ key: "IES-2", fields: { summary: "KMP: Checkin", issuetype: { name: "Task" } } }),
          stderr: "",
        };
      }
      claudeArgs = args;
      prompt = input ?? "";
      return {
        stdout: JSON.stringify({ result: '{"scope":"KMP","summary":"ok","criteria":[]}' }),
        stderr: "",
      };
    };
    const check = await acCheck({ headRef: "IES-2-checkin", title: "Checkin", description: "" }, DIFF, files, undefined, undefined, run);
    expect(check?.ticket.key).toBe("IES-2");
    expect(prompt).toContain("IES-2 (Task");
    expect(prompt).toContain("+fun checkin() {}");
    expect(prompt).toContain("Swiss spelling");
    expect(claudeArgs).toEqual(expect.arrayContaining(["--tools", "", "--strict-mcp-config"]));
  });
  it("lets Claude read the repo when the checkout is the reviewed repo", async () => {
    let prompt = "";
    let claudeArgs: string[] = [];
    let cwd: string | undefined;
    const run: Runner = async (cmd, args, input, opts) => {
      if (cmd === "acli") {
        if (args[2] === "status") return { stdout: "✓ Authenticated\n  Site: acme.atlassian.net", stderr: "" };
        return {
          stdout: JSON.stringify({ key: "IES-2", fields: { summary: "KMP: Checkin", issuetype: { name: "Task" } } }),
          stderr: "",
        };
      }
      claudeArgs = args;
      prompt = input ?? "";
      cwd = opts?.cwd;
      return { stdout: JSON.stringify({ result: '{"criteria":[]}' }), stderr: "" };
    };
    await acCheck({ headRef: "IES-2-checkin", title: "Checkin", description: "" }, DIFF, files, undefined, "/repo", run);
    expect(cwd).toBe("/repo");
    expect(claudeArgs).toEqual(expect.arrayContaining(["--tools", "Read,Grep,Glob", "--allowedTools", "Read,Grep,Glob"]));
    expect(prompt).toContain("You can read the repository");
    expect(prompt).toContain("Never end with a task for the reader");
  });
});
