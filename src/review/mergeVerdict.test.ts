import { describe, expect, it } from "vitest";
import type { ExistingComment, MergeSignals } from "../host/types.js";
import type { AcCheck, AcCriterion } from "./acCheck.js";
import type { ArchitectFinding } from "./architect.js";
import { mergeVerdict, type MergeVerdictInput } from "./mergeVerdict.js";

const GREEN: MergeSignals = { ci: "passing", failedChecks: [], conflicts: "none" };

function finding(over: Partial<ArchitectFinding>): ArchitectFinding {
  return { path: "a.ts", line: 3, severity: "important", comment: "Breaks login.", anchored: true, ...over };
}

function ticket(criteria: AcCriterion[]): AcCheck {
  return {
    ticket: { key: "IES-1", type: "Story", summary: "", status: "", description: "" },
    scope: "",
    summary: "",
    criteria,
  };
}

function comment(over: Partial<ExistingComment>): ExistingComment {
  return { id: "1", path: "a.ts", line: 1, author: "bob", body: "?", resolved: false, reactions: [], ...over };
}

/** A clean, open PR with both checks done and nothing to say. */
function input(over: Partial<MergeVerdictInput> = {}): MergeVerdictInput {
  return {
    meta: { host: "github", state: "open", merge: GREEN },
    existingComments: [],
    architect: { status: "done", result: { verdict: "clean", summary: "", findings: [] } },
    acCheck: { status: "done", result: null },
    ...over,
  };
}

function withFindings(findings: ArchitectFinding[], dismissed?: number[]): MergeVerdictInput {
  return input({ architect: { status: "done", result: { verdict: "issues", summary: "", findings } }, dismissed });
}

describe("mergeVerdict", () => {
  it("is ready when nothing stands in the way", () => {
    expect(mergeVerdict(input())).toEqual({ level: "ready", reasons: [], waiting: [] });
  });

  it("has no verdict for merged or closed PRs", () => {
    expect(mergeVerdict(input({ meta: { host: "github", state: "merged" } }))).toBeNull();
    expect(mergeVerdict(input({ meta: { host: "github", state: "closed" } }))).toBeNull();
  });

  it("blocks a draft", () => {
    expect(mergeVerdict(input({ meta: { host: "github", state: "draft", merge: GREEN } }))?.reasons).toEqual([
      { kind: "draft", blocking: true, text: "Still a draft" },
    ]);
  });

  it("blocks on conflicts, not while the host is still checking", () => {
    const v = (conflicts: MergeSignals["conflicts"]) =>
      mergeVerdict(input({ meta: { host: "github", state: "open", merge: { ...GREEN, conflicts } } }));
    expect(v("conflicting")?.reasons).toEqual([
      { kind: "conflicts", blocking: true, text: "Conflicts with the base branch" },
    ]);
    expect(v("unknown")?.level).toBe("ready");
  });

  it("blocks on failing CI, naming up to three checks", () => {
    const v = (failedChecks: string[]) =>
      mergeVerdict(input({ meta: { host: "github", state: "open", merge: { ...GREEN, ci: "failing", failedChecks } } }));
    expect(v(["lint"])?.reasons[0]).toEqual({ kind: "ci", blocking: true, text: "CI is failing: lint" });
    expect(v(["a", "b", "c", "d", "e"])?.reasons[0]?.text).toBe("CI is failing: a, b, c and 2 more");
    expect(v([])?.reasons[0]?.text).toBe("CI is failing");
  });

  it("notes CI that is still running, and says nothing about no CI", () => {
    const v = (ci: MergeSignals["ci"]) => mergeVerdict(input({ meta: { host: "github", state: "open", merge: { ...GREEN, ci } } }));
    expect(v("pending")).toEqual({
      level: "notes",
      reasons: [{ kind: "ci", blocking: false, text: "CI is still running" }],
      waiting: [],
    });
    expect(v("none")?.level).toBe("ready");
  });

  it("blocks on each open important finding, with its first sentence and anchor", () => {
    const v = mergeVerdict(
      withFindings([
        finding({ comment: "Token is never refreshed.\nUse the refresh call." }),
        finding({ comment: "Leaks the session.", anchored: false }),
      ]),
    );
    expect(v?.level).toBe("blocked");
    expect(v?.reasons).toEqual([
      { kind: "finding", blocking: true, text: "Token is never refreshed.", path: "a.ts", line: 3 },
      { kind: "finding", blocking: true, text: "Leaks the session." },
    ]);
  });

  it("cuts a long finding to one short line", () => {
    const text = mergeVerdict(withFindings([finding({ comment: "x".repeat(300) })]))?.reasons[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(140);
    expect(text.endsWith("…")).toBe(true);
  });

  it("skips stale and dismissed findings", () => {
    const v = mergeVerdict(
      withFindings([finding({ stale: true }), finding({ comment: "Dismissed." }), finding({ comment: "Kept." })], [1]),
    );
    expect(v?.reasons.map((r) => r.text)).toEqual(["Kept."]);
  });

  it("notes design and convention findings, ignores nits and pre-existing ones", () => {
    const v = mergeVerdict(
      withFindings([
        finding({ severity: "design", comment: "Split this." }),
        finding({ severity: "convention", comment: "Use the logger." }),
        finding({ severity: "nit", comment: "Typo." }),
        finding({ severity: "pre-existing", comment: "Old bug." }),
      ]),
    );
    expect(v?.level).toBe("notes");
    expect(v?.reasons.map((r) => [r.text, r.blocking])).toEqual([
      ["Split this.", false],
      ["Use the logger.", false],
    ]);
  });

  it("blocks on missing and partial criteria only", () => {
    const v = mergeVerdict(
      input({
        acCheck: {
          status: "done",
          result: ticket([
            { id: "AC1", text: "Login works", status: "met", note: "" },
            { id: "3", text: "Shows a dialog", status: "missing", note: "", path: "b.ts", line: 9, anchored: true },
            { text: "Logs out", status: "partial", note: "" },
            { id: "AC4", text: "Android UI", status: "later", note: "" },
          ]),
        },
      }),
    );
    expect(v?.reasons).toEqual([
      { kind: "criterion", blocking: true, text: "AC3 missing: Shows a dialog", path: "b.ts", line: 9 },
      { kind: "criterion", blocking: true, text: "Criterion partial: Logs out" },
    ]);
  });

  it("ignores a ticket check that is off or found no ticket", () => {
    for (const acCheck of [{ status: "off" }, { status: "done", result: null }] as const) {
      expect(mergeVerdict(input({ acCheck }))?.level).toBe("ready");
    }
  });

  it("counts open review threads by line", () => {
    const v = mergeVerdict(
      input({
        existingComments: [
          comment({ id: "1", line: 1 }),
          comment({ id: "2", line: 1 }),
          comment({ id: "3", line: 5 }),
          comment({ id: "4", line: 8, resolved: true }),
        ],
      }),
    );
    expect(v?.reasons).toEqual([{ kind: "threads", blocking: true, text: "2 open review threads" }]);
    expect(mergeVerdict(input({ existingComments: [comment({})] }))?.reasons[0]?.text).toBe("1 open review thread");
  });

  it("says when the Claude review didn't run or failed", () => {
    expect(mergeVerdict(input({ architect: { status: "off" } }))?.reasons).toEqual([
      { kind: "no-review", blocking: false, text: "Claude review didn't run: this covers only CI, threads and the ticket" },
    ]);
    expect(mergeVerdict(input({ architect: { status: "failed" } }))?.reasons[0]?.text).toBe(
      "Claude review failed: this covers only CI, threads and the ticket",
    );
  });

  it("is pending while a check runs and nothing blocks", () => {
    const v = mergeVerdict(input({ architect: { status: "running" }, acCheck: { status: "running" } }));
    expect(v).toEqual({ level: "pending", reasons: [], waiting: ["Claude review", "Ticket check"] });
    const withNote = mergeVerdict(
      input({ acCheck: { status: "running" }, meta: { host: "github", state: "open", merge: { ...GREEN, ci: "pending" } } }),
    );
    expect(withNote?.level).toBe("pending");
  });

  it("is blocked even while a check runs, and lists blocking reasons first", () => {
    const v = mergeVerdict({
      ...withFindings([finding({ severity: "design", comment: "Split this." }), finding({ comment: "Breaks." })]),
      meta: { host: "github", state: "draft", merge: { ci: "failing", failedChecks: ["test"], conflicts: "conflicting" } },
      acCheck: { status: "running" },
      existingComments: [comment({})],
    });
    expect(v?.level).toBe("blocked");
    expect(v?.waiting).toEqual(["Ticket check"]);
    expect(v?.reasons.map((r) => r.kind)).toEqual(["draft", "conflicts", "ci", "finding", "threads", "finding"]);
    expect(v?.reasons.map((r) => r.blocking)).toEqual([true, true, true, true, true, false]);
  });

  it("is ready for a local review, which has no host signals", () => {
    expect(mergeVerdict(input({ meta: { host: "local", state: "open" } }))?.level).toBe("ready");
  });

  it("notes when the host didn't report CI and conflicts", () => {
    expect(mergeVerdict(input({ meta: { host: "github", state: "open" } }))).toMatchObject({
      level: "notes",
      reasons: [{ kind: "ci", blocking: false, text: "CI and conflicts unknown: the host didn't report them" }],
    });
  });

  it("notes a failed ticket check", () => {
    expect(mergeVerdict(input({ acCheck: { status: "failed" } }))).toMatchObject({
      level: "notes",
      reasons: [{ kind: "no-review", text: "Ticket check failed: the acceptance criteria aren't covered" }],
    });
  });
});
