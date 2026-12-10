import { describe, it, expect } from "vitest";
import { architectReview, validateFindings } from "./architect.js";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { Runner } from "../util/exec.js";

const DIFF = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,2 @@
 context
-x
+y
`;

describe("validateFindings", () => {
  it("anchors a finding whose path+line exists in the diff", () => {
    const diff = parseUnifiedDiff(DIFF);
    const out = validateFindings(
      [{ path: "a.ts", line: 2, severity: "important", comment: "breaks" }],
      diff.files,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.anchored).toBe(true);
  });

  it("keeps but marks unanchored when the path doesn't match any file", () => {
    const diff = parseUnifiedDiff(DIFF);
    const out = validateFindings(
      [{ path: "missing.ts", line: 2, severity: "nit", comment: "hmm" }],
      diff.files,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.anchored).toBe(false);
  });

  it("keeps but marks unanchored when the line isn't a new-side line in the file's hunks", () => {
    const diff = parseUnifiedDiff(DIFF);
    const out = validateFindings(
      [{ path: "a.ts", line: 999, severity: "design", comment: "hmm" }],
      diff.files,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.anchored).toBe(false);
  });

  it("defaults unknown severities to nit", () => {
    const diff = parseUnifiedDiff(DIFF);
    const out = validateFindings(
      [{ path: "a.ts", line: 2, severity: "catastrophic", comment: "hmm" }],
      diff.files,
    );
    expect(out[0]!.severity).toBe("nit");
  });

  it("drops malformed entries (missing required fields)", () => {
    const diff = parseUnifiedDiff(DIFF);
    const out = validateFindings(
      [
        { path: "a.ts", line: 2 }, // no comment
        { line: 2, comment: "hmm" }, // no path
        { path: "a.ts", comment: "hmm" }, // no line
        null,
        "nope",
      ],
      diff.files,
    );
    expect(out).toHaveLength(0);
  });

  it("returns an empty array when raw isn't an array", () => {
    const diff = parseUnifiedDiff(DIFF);
    expect(validateFindings(undefined, diff.files)).toEqual([]);
    expect(validateFindings({}, diff.files)).toEqual([]);
  });

  it("folds a separate fix from older answers into the comment", () => {
    const files = parseUnifiedDiff(DIFF).files;
    const out = validateFindings(
      [
        { path: "a.ts", line: 2, severity: "nit", comment: "Breaks on null.", fix: "  Guard it.  " },
        { path: "a.ts", line: 2, severity: "nit", comment: "hmm2", fix: "   " },
      ],
      files,
    );
    expect(out[0]!.comment).toBe("Breaks on null. Guard it.");
    expect(out[1]!.comment).toBe("hmm2");
    expect(out[0]).not.toHaveProperty("fix");
  });
});

describe("architectReview", () => {
  it("calls claude and returns a validated review", async () => {
    const diff = parseUnifiedDiff(DIFF);
    const run: Runner = async (cmd, args) => {
      expect(cmd).toBe("claude");
      expect(args).toContain("--model");
      return {
        stdout: JSON.stringify({
          result:
            '{"verdict":"issues","summary":"1 important","findings":[{"path":"a.ts","line":2,"severity":"important","comment":"breaks at runtime","fix":"guard it"}]}',
        }),
        stderr: "",
      };
    };
    const review = await architectReview(DIFF, diff.files, "sonnet", undefined, run);
    expect(review.verdict).toBe("issues");
    expect(review.findings).toHaveLength(1);
    expect(review.findings[0]!.anchored).toBe(true);
  });

  it("defaults to a clean verdict with a default summary when claude reports no findings", async () => {
    const diff = parseUnifiedDiff(DIFF);
    const run: Runner = async () => ({
      stdout: JSON.stringify({ result: '{"verdict":"clean","findings":[]}' }),
      stderr: "",
    });
    const review = await architectReview(DIFF, diff.files, undefined, undefined, run);
    expect(review.verdict).toBe("clean");
    expect(review.summary).toBe("No blocking issues found.");
  });

  it("on a follow-up, tells Claude the diff is only what's new and what it already reported", async () => {
    const diff = parseUnifiedDiff(DIFF);
    let prompt = "";
    const run: Runner = async (_cmd, _args, input) => {
      prompt = input ?? "";
      return { stdout: JSON.stringify({ result: '{"verdict":"clean","findings":[]}' }), stderr: "" };
    };
    const reported = [{ path: "a.ts", line: 2, severity: "nit" as const, comment: "Name it x.", anchored: true }];
    await architectReview(DIFF, diff.files, undefined, undefined, run, reported);
    expect(prompt).toContain("only the hunks that are new or changed since then");
    expect(prompt).toContain("- a.ts:2 (nit) Name it x.");
    await architectReview(DIFF, diff.files, undefined, undefined, run);
    expect(prompt).not.toContain("reviewed before");
  });

  it("throws when claude returns an error envelope", async () => {
    const diff = parseUnifiedDiff(DIFF);
    const run: Runner = async () => ({
      stdout: JSON.stringify({ is_error: true }),
      stderr: "",
    });
    await expect(architectReview(DIFF, diff.files, undefined, undefined, run)).rejects.toThrow();
  });

  it("lets Claude read the repo, and asks for conventions, when given the checkout", async () => {
    const diff = parseUnifiedDiff(DIFF);
    let seen: { args: string[]; input?: string; cwd?: string } = { args: [] };
    const run: Runner = async (cmd, args, input, opts) => {
      if (cmd === "git") return { stdout: "v0.2.0\nv0.1.0\n", stderr: "" };
      seen = { args, input, cwd: opts?.cwd };
      return {
        stdout: JSON.stringify({
          result:
            '{"verdict":"issues","findings":[{"path":"a.ts","line":2,"severity":"convention","comment":"other features use a UseCase"}]}',
        }),
        stderr: "",
      };
    };
    const review = await architectReview(DIFF, diff.files, undefined, "/repo", run);
    expect(seen.cwd).toBe("/repo");
    expect(seen.args.slice(seen.args.indexOf("--tools"), seen.args.indexOf("--tools") + 2)).toEqual(["--tools", "Read,Grep,Glob"]);
    expect(seen.args).toEqual(expect.arrayContaining(["--allowedTools", "Read,Grep,Glob", "--strict-mcp-config"]));
    expect(seen.input).toContain('"convention"');
    expect(review.findings[0]!.severity).toBe("convention");
  });

  it("weighs backward compatibility by the project's stage, and returns that stage", async () => {
    const diff = parseUnifiedDiff(DIFF);
    let prompt = "";
    const run: Runner = async (cmd, _args, input) => {
      if (cmd === "git") return { stdout: "", stderr: "" };
      prompt = input ?? "";
      return {
        stdout: JSON.stringify({
          result: '{"stage":"In development — version 0.3.0, no tags","verdict":"clean","findings":[]}',
        }),
        stderr: "",
      };
    };
    const review = await architectReview(DIFF, diff.files, undefined, "/repo", run);
    expect(review.stage).toBe("In development — version 0.3.0, no tags");
    expect(prompt).toContain("Git tags in this checkout: none.");
    expect(prompt).toContain("In development: don't report these");
    expect(prompt).toContain("One sentence is the goal, two the hard limit");
  });

  it("stays diff-only without a checkout", async () => {
    const diff = parseUnifiedDiff(DIFF);
    let seen: { args: string[]; input?: string } = { args: [] };
    const run: Runner = async (_cmd, args, input) => {
      seen = { args, input };
      return { stdout: JSON.stringify({ result: '{"verdict":"clean","findings":[]}' }), stderr: "" };
    };
    await architectReview(DIFF, diff.files, undefined, undefined, run);
    expect(seen.args).not.toContain("--allowedTools");
    expect(seen.input).not.toContain('"convention"');
  });

  it("propagates errors from the runner (e.g. claude missing)", async () => {
    const diff = parseUnifiedDiff(DIFF);
    const run: Runner = async () => {
      throw new Error("claude missing");
    };
    await expect(architectReview(DIFF, diff.files, undefined, undefined, run)).rejects.toThrow(
      "claude missing",
    );
  });
});
