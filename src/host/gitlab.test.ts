import { describe, it, expect } from "vitest";
import { GitLabHost, projectPathFromRemote } from "./gitlab.js";
import type { Runner } from "../util/exec.js";

/** Fake glab: matches the first response key contained in the joined args. */
function recorder(responses: Record<string, string>) {
  const calls: string[][] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = Object.keys(responses).find((k) => args.join(" ").includes(k));
    return { stdout: key ? responses[key]! : "", stderr: "" };
  };
  return { run, calls };
}

const MR = JSON.stringify({
  iid: 5, title: "t", author: { username: "a" }, web_url: "u",
  source_branch: "f", target_branch: "main", sha: "sha",
  diff_refs: { base_sha: "b", head_sha: "h", start_sha: "s" }, state: "opened",
});

const DISCUSSIONS = JSON.stringify([
  {
    notes: [
      { id: 42, system: false, body: "nit", author: { username: "bob" }, resolved: false,
        position: { new_path: "a.ts", new_line: 3 } },
    ],
  },
]);

describe("GitLabHost reactions", () => {
  it("attaches award emoji to fetched comments", async () => {
    const { run } = recorder({
      award_emoji: JSON.stringify([
        { id: 1, name: "thumbsup", user: { username: "me" } },
        { id: 2, name: "thumbsup", user: { username: "bob" } },
        { id: 3, name: "party_blob", user: { username: "bob" } },
      ]),
      discussions: DISCUSSIONS,
      "api user": JSON.stringify({ username: "me" }),
      merge_requests: MR,
    });
    const host = new GitLabHost(5, "group/repo", run);
    const { comments } = await host.fetch();
    expect(comments).toEqual([
      {
        id: "42",
        path: "a.ts",
        line: 3,
        author: "bob",
        body: "nit",
        resolved: false,
        reactions: [
          { content: "+1", count: 2, viewerReacted: true },
          { content: "party_blob", count: 1, viewerReacted: false },
        ],
      },
    ]);
  });

  it("adds an award by mapped name", async () => {
    const { run, calls } = recorder({
      award_emoji: JSON.stringify([{ id: 9, name: "tada", user: { username: "me" } }]),
      "api user": JSON.stringify({ username: "me" }),
    });
    const host = new GitLabHost(5, "group/repo", run);
    const reactions = await host.toggleReaction("42", "hooray", false);
    expect(reactions).toEqual([{ content: "hooray", count: 1, viewerReacted: true }]);

    const post = calls.find((c) => c.includes("POST"))!;
    expect(post).toContain("name=tada");
    expect(post).toContain("projects/group%2Frepo/merge_requests/5/notes/42/award_emoji");
  });

  it("removes only the viewer's own award", async () => {
    const { run, calls } = recorder({
      award_emoji: JSON.stringify([
        { id: 1, name: "thumbsup", user: { username: "bob" } },
        { id: 2, name: "thumbsup", user: { username: "me" } },
      ]),
      "api user": JSON.stringify({ username: "me" }),
    });
    const host = new GitLabHost(5, "group/repo", run);
    await host.toggleReaction("42", "+1", true);

    const del = calls.find((c) => c.includes("DELETE"))!;
    expect(del[del.length - 1]).toBe(
      "projects/group%2Frepo/merge_requests/5/notes/42/award_emoji/2",
    );
  });
});

describe("GitLabHost merge signals", () => {
  /** Fetches an MR with the given extra fields and returns `meta.merge` plus the glab calls. */
  async function mergeFor(fields: object, responses: Record<string, string> = {}) {
    const { run, calls } = recorder({
      ...responses,
      discussions: "[]",
      merge_requests: JSON.stringify({ ...JSON.parse(MR), ...fields }),
    });
    const { meta } = await new GitLabHost(5, "group/repo", run).fetch();
    return { merge: meta.merge, calls };
  }

  it("names the failed jobs of a failed pipeline, from the pipeline's own project", async () => {
    const { merge, calls } = await mergeFor(
      {
        head_pipeline: { id: 99, project_id: 123, status: "failed" },
        has_conflicts: false,
        detailed_merge_status: "ci_must_pass",
      },
      {
        "pipelines/99/jobs": JSON.stringify([
          { name: "test", allow_failure: false },
          { name: "lint", allow_failure: true },
        ]),
      },
    );
    expect(merge).toEqual({ ci: "failing", failedChecks: ["test"], conflicts: "none" });
    expect(calls.some((c) => c.includes("projects/123/pipelines/99/jobs?scope[]=failed&per_page=100")))
      .toBe(true);
  });

  it("still reports a failing pipeline when the job names can't be read", async () => {
    const { run: base } = recorder({ discussions: "[]", merge_requests: JSON.stringify({
      ...JSON.parse(MR), head_pipeline: { id: 99, status: "failed" }, has_conflicts: false,
    }) });
    const run: Runner = async (cmd, args, input) => {
      if (args.join(" ").includes("/jobs")) throw new Error("403");
      return base(cmd, args, input);
    };
    const { meta } = await new GitLabHost(5, "group/repo", run).fetch();
    expect(meta.merge).toEqual({ ci: "failing", failedChecks: [], conflicts: "none" });
  });

  it("maps pipeline status to CI", async () => {
    const ci = async (status: string) =>
      (await mergeFor({ head_pipeline: { id: 1, status }, has_conflicts: false })).merge?.ci;
    expect(await ci("running")).toBe("pending");
    expect(await ci("manual")).toBe("pending");
    expect(await ci("success")).toBe("passing");
    expect(await ci("skipped")).toBe("passing");
    expect(await ci("canceled")).toBe("failing");
  });

  it("reports no CI when the MR has no pipeline", async () => {
    const { merge, calls } = await mergeFor({ head_pipeline: null, has_conflicts: false });
    expect(merge).toEqual({ ci: "none", failedChecks: [], conflicts: "none" });
    expect(calls.some((c) => c.some((a) => a.includes("/jobs")))).toBe(false);
  });

  it("maps the merge check to conflicts", async () => {
    const conflicts = async (fields: object) =>
      (await mergeFor({ head_pipeline: null, ...fields })).merge?.conflicts;
    // has_conflicts wins even when detailed_merge_status names another blocker
    expect(await conflicts({ has_conflicts: true, detailed_merge_status: "requested_changes" }))
      .toBe("conflicting");
    expect(await conflicts({ has_conflicts: false, detailed_merge_status: "conflict" }))
      .toBe("conflicting");
    expect(await conflicts({ has_conflicts: false, detailed_merge_status: "checking" }))
      .toBe("unknown");
    expect(await conflicts({ has_conflicts: false, detailed_merge_status: "unchecked" }))
      .toBe("unknown");
    expect(await conflicts({ has_conflicts: false, detailed_merge_status: "not_approved" }))
      .toBe("none");
    expect(await conflicts({})).toBe("unknown");
  });
});

describe("projectPathFromRemote", () => {
  it.each([
    ["git@gitlab.com:group/sub/repo.git", "group/sub/repo"],
    ["https://gitlab.com/group/sub/repo.git", "group/sub/repo"],
    ["ssh://git@gitlab.example.com:22222/group/repo.git", "group/repo"],
    ["ssh://git@gitlab.example.com/group/repo.git", "group/repo"],
  ])("%s → %s", (remote, path) => {
    expect(projectPathFromRemote(remote)).toBe(path);
  });
});
