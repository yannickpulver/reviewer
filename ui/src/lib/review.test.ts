import { describe, expect, it } from "vitest";
import type { DiffFile, Hunk } from "../types";
import { indexHunks } from "./diff";
import { allViewed, groupFiles, hunkHash, nextOpen, restoreDrafts } from "./review";

const hunk = (id: string, newStart: number, lines: [string, string][]): Hunk => ({
  id,
  header: "",
  oldStart: newStart,
  oldLines: 1,
  newStart,
  newLines: lines.length,
  lines: lines.map(([t, content], i) => ({
    type: t === "+" ? "add" : t === "-" ? "del" : "context",
    content,
    oldLineNo: t === "+" ? null : newStart + i,
    newLineNo: t === "-" ? null : newStart + i,
  })),
});

const file = (path: string, hunks: Hunk[]): DiffFile => ({ path, oldPath: path, status: "modified", binary: false, hunks });

describe("hunkHash", () => {
  it("ignores where the hunk sits, not what it changes", () => {
    const a = hunk("H0", 10, [["-", "old"], ["+", "new"]]);
    const moved = hunk("H3", 42, [["-", "old"], ["+", "new"]]);
    const edited = hunk("H0", 10, [["-", "old"], ["+", "newer"]]);
    expect(hunkHash("a.ts", a)).toBe(hunkHash("a.ts", moved));
    expect(hunkHash("a.ts", a)).not.toBe(hunkHash("a.ts", edited));
    expect(hunkHash("a.ts", a)).not.toBe(hunkHash("b.ts", a));
  });
});

describe("groupFiles", () => {
  it("collects a group's hunks per file with line counts", () => {
    const files = [
      file("a.ts", [hunk("H0", 1, [["-", "x"], ["+", "y"], ["+", "z"]]), hunk("H1", 9, [[" ", "c"], ["+", "w"]])]),
      file("b.ts", [hunk("H0", 1, [["-", "q"]])]),
    ];
    const out = groupFiles(
      { title: "G", importance: "high", summary: "", hunks: ["a.ts:H0", "b.ts:H0", "a.ts:H1"] },
      indexHunks(files),
    );
    expect(out.map((f) => [f.path, f.hunks.length, f.added, f.removed])).toEqual([
      ["a.ts", 2, 3, 1],
      ["b.ts", 1, 0, 1],
    ]);
  });
});

describe("allViewed / nextOpen", () => {
  it("needs every hash, and never counts an empty group", () => {
    expect(allViewed(["a", "b"], new Set(["a", "b", "c"]))).toBe(true);
    expect(allViewed(["a", "b"], new Set(["a"]))).toBe(false);
    expect(allViewed([], new Set(["a"]))).toBe(false);
  });

  it("walks forward to the next unfinished group, wrapping around", () => {
    const done = new Set([1]);
    expect(nextOpen([0, 1, 2, 3], 0, (i) => done.has(i))).toBe(2);
    expect(nextOpen([0, 1, 2, 3], 3, (i) => done.has(i))).toBe(0);
    expect(nextOpen([0, 1], 0, (i) => i !== 0)).toBeUndefined();
  });
});

describe("restoreDrafts", () => {
  it("keeps drafts whose line is still in the diff", () => {
    const files = [file("a.ts", [hunk("H0", 5, [["-", "x"], ["+", "y"], [" ", "z"]])])];
    const { kept, lost } = restoreDrafts(
      [
        { path: "a.ts", line: 6, body: "on context" },
        { path: "a.ts", line: 50, body: "gone" },
      ],
      files,
    );
    expect(Object.values(kept).map((c) => c.body)).toEqual(["on context"]);
    expect(lost.map((c) => c.body)).toEqual(["gone"]);
  });
});
