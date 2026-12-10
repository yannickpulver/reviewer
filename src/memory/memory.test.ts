import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { Grouping } from "../group/types.js";
import type { ArchitectReview } from "../review/architect.js";
import {
  emptyMemory,
  loadMemory,
  mergeFollowUp,
  NEW_COMMITS,
  recallAcCheck,
  recallArchitect,
  recallGrouping,
  rememberDiff,
  saveMemory,
} from "./memory.js";

const FIRST = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 const a = 1;
+const bug = risky();
 const b = 2;
 const c = 3;
diff --git a/src/kept.ts b/src/kept.ts
--- a/src/kept.ts
+++ b/src/kept.ts
@@ -1,2 +1,3 @@
 x
+const kept = true;
 y`;

// A new commit fixed the bug line and added new.ts.
const SECOND = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 const a = 1;
+const safe = value();
 const b = 2;
 const c = 3;
diff --git a/src/kept.ts b/src/kept.ts
--- a/src/kept.ts
+++ b/src/kept.ts
@@ -1,2 +1,3 @@
 x
+const kept = true;
 y
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+const fresh = 1;
+const also = 2;`;

const firstFiles = parseUnifiedDiff(FIRST).files;
const secondFiles = parseUnifiedDiff(SECOND).files;

const GROUPING: Grouping = {
  groups: [
    { title: "Risky bit", importance: "high", summary: "", hunks: ["src/a.ts:H0"] },
    { title: "Flag", importance: "low", summary: "", hunks: ["src/kept.ts:H0"] },
  ],
  ungrouped: [],
};

const REVIEW: ArchitectReview = {
  verdict: "issues",
  summary: "1 important, 1 nit",
  findings: [
    { path: "src/a.ts", line: 2, severity: "important", comment: "risky() throws.", anchored: true },
    { path: "src/kept.ts", line: 2, severity: "nit", comment: "Name it isKept.", anchored: true },
  ],
};

function memoryOf(diffText: string) {
  const memory = emptyMemory();
  const diff = rememberDiff(memory, diffText);
  memory.grouping = { diff, grouping: GROUPING };
  memory.architect = { diff, review: REVIEW };
  memory.acCheck = { diff, check: null };
  return memory;
}

describe("recall", () => {
  it("reuses everything as is for the same diff", () => {
    const memory = memoryOf(FIRST);
    expect(recallGrouping(memory, FIRST, firstFiles)).toEqual({ kind: "same", grouping: GROUPING });
    expect(recallArchitect(memory, FIRST, firstFiles)).toEqual({ review: REVIEW, stale: 0, delta: [] });
    expect(recallAcCheck(memory, FIRST)).toEqual({ check: null, same: true });
  });

  it("carries the grouping onto new commits and hands only new files to Claude", () => {
    const recalled = recallGrouping(memoryOf(FIRST), SECOND, secondFiles);
    if (recalled?.kind !== "carried") throw new Error("expected a carried grouping");
    expect(recalled.carried.grouping.groups.map((g) => g.title)).toEqual([NEW_COMMITS, "Risky bit", "Flag"]);
    expect(recalled.rest.groups.map((g) => g.title)).toEqual(["Risky bit", "Flag"]);
    expect(recalled.fresh.map((f) => f.path)).toEqual(["src/new.ts"]);
  });

  it("moves findings onto new commits, marks fixed ones stale and names the hunks Claude hasn't seen", () => {
    const recalled = recallArchitect(memoryOf(FIRST), SECOND, secondFiles)!;
    expect(recalled.stale).toBe(1);
    expect(recalled.review.findings.map((f) => f.stale)).toEqual([true, false]);
    // The stale important finding no longer counts.
    expect(recalled.review.summary).toBe("1 nit");
    expect(recalled.delta.map((f) => `${f.path}:${f.hunks.map((h) => h.id).join(",")}`)).toEqual([
      "src/a.ts:H0",
      "src/new.ts:H0",
    ]);
    expect(recallAcCheck(memoryOf(FIRST), SECOND)).toEqual({ check: null, same: false });
  });

  it("recalls nothing without an earlier run", () => {
    expect(recallGrouping(emptyMemory(), FIRST, firstFiles)).toBeNull();
    expect(recallArchitect(emptyMemory(), FIRST, firstFiles)).toBeNull();
    expect(recallAcCheck(emptyMemory(), FIRST)).toBeNull();
  });
});

describe("mergeFollowUp", () => {
  it("puts new findings after the old ones, so saved indexes stay valid", () => {
    const next: ArchitectReview = {
      verdict: "issues",
      summary: "1 design",
      findings: [{ path: "src/new.ts", line: 1, severity: "design", comment: "Split it.", anchored: true }],
    };
    const merged = mergeFollowUp(REVIEW, next);
    expect(merged.findings.map((f) => f.comment)).toEqual(["risky() throws.", "Name it isKept.", "Split it."]);
    expect(merged.verdict).toBe("issues");
    expect(merged.summary).toBe("1 important, 1 nit, 1 design");
  });
});

describe("loadMemory / saveMemory", () => {
  it("round-trips and keeps only the diffs results still refer to", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-memory-"));
    const memory = memoryOf(FIRST);
    // The architect review moved on to the second diff; the first is still the grouping's.
    memory.architect = { diff: rememberDiff(memory, SECOND), review: REVIEW };
    rememberDiff(memory, "unused");
    await saveMemory(dir, "k", memory);
    const loaded = await loadMemory(dir, "k");
    expect(Object.values(loaded.diffs).sort()).toEqual([FIRST, SECOND].sort());
    expect(loaded.grouping).toEqual(memory.grouping);
    expect(JSON.parse(readFileSync(join(dir, "k.memory.json"), "utf8")).architect.review).toEqual(REVIEW);
  });

  it("starts empty when there's no file or it's broken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-memory-"));
    expect(await loadMemory(dir, "missing")).toEqual(emptyMemory());
  });
});
