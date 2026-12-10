import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, it, expect } from "vitest";
import type { Grouping } from "../group/types.js";
import type { Host, MergeSignals } from "../host/types.js";
import { applyGrouping, queueEntry, reviewSize, startServer } from "./server.js";
import type { PhoneTestResponse, QueueEntry, ReadyState, ReviewPayload, VerdictResponse } from "./payload.js";
import { rememberDiff, saveMemory, type Memory } from "../memory/memory.js";
import type { ArchitectReview } from "../review/architect.js";
import { reviewKey } from "./store.js";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { MergeVerdict } from "../review/mergeVerdict.js";

// Review state goes to a temp dir, never to the real ~/.local/state.
beforeAll(() => {
  process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), "reviewer-state-"));
});

const FALLBACK: Grouping = {
  groups: [{ title: "All changes", importance: "medium", summary: "", hunks: ["a.ts:H0"] }],
  ungrouped: [],
};

const REAL: Grouping = {
  groups: [{ title: "Auth", importance: "high", summary: "s", hunks: ["a.ts:H0"] }],
  ungrouped: [],
};

function readyState(rev: number, pending: boolean): ReadyState {
  return {
    status: "ready",
    meta: {
      host: "local",
      id: 0,
      title: "t",
      author: "a",
      url: "",
      baseRef: "main",
      headRef: "topic",
      headSha: "abc",
      state: "open",
      description: "",
    },
    files: [],
    grouping: FALLBACK,
    existingComments: [],
    diffScope: "full",
    reactionsSupported: false,
    rev,
    ...(pending ? { groupingPending: true } : {}),
  };
}

describe("applyGrouping", () => {
  it("swaps the grouping in and bumps rev when nothing refreshed", () => {
    const res = applyGrouping(readyState(0, true), REAL, 0);
    expect(res.dropped).toBe(false);
    expect(res.state.grouping).toBe(REAL);
    expect(res.state.rev).toBe(1);
    expect(res.state.groupingPending).toBeUndefined();
  });

  it("drops a grouping computed against an older diff but clears the pending flag", () => {
    const res = applyGrouping(readyState(1, true), REAL, 0);
    expect(res.dropped).toBe(true);
    expect(res.state.grouping).toBe(FALLBACK);
    expect(res.state.rev).toBe(1);
    expect(res.state.groupingPending).toBeUndefined();
  });

  it("drops a grouping that lands while a refresh is in flight", () => {
    const res = applyGrouping(readyState(0, true), REAL, 0, true);
    expect(res.dropped).toBe(true);
    expect(res.state.grouping).toBe(FALLBACK);
    expect(res.state.rev).toBe(0);
    expect(res.state.groupingPending).toBeUndefined();
  });

  it("keeps the state ready in both cases", () => {
    expect(applyGrouping(readyState(0, true), REAL, 0).state.status).toBe("ready");
    expect(applyGrouping(readyState(2, true), REAL, 0).state.status).toBe("ready");
  });
});

describe("queueEntry", () => {
  const label = { id: 7, title: "From picker", author: "bob" };

  it("shows the picker's label while the diff is still fetching", () => {
    expect(queueEntry(1, label, { status: "building", step: "fetching" }, null)).toEqual({
      slot: 1,
      id: 7,
      title: "From picker",
      author: "bob",
      status: "fetching",
    });
  });

  it("takes the review's own meta once ready, and reports pending grouping", () => {
    const e = queueEntry(0, label, readyState(0, true), null);
    expect(e).toMatchObject({ id: 0, title: "t", author: "a", status: "grouping" });
    expect(queueEntry(0, label, readyState(1, false), null).status).toBe("ready");
  });

  it("marks errors and submitted reviews", () => {
    expect(queueEntry(0, label, { status: "error", message: "x" }, null).status).toBe("error");
    expect(queueEntry(0, label, readyState(1, false), "https://pr").submitted).toBe("https://pr");
  });

  it("carries the verdict's level once the review is ready", () => {
    const blocked: MergeVerdict = { level: "blocked", reasons: [], waiting: [] };
    expect(queueEntry(0, label, readyState(1, false), null, blocked).verdict).toBe("blocked");
    expect(queueEntry(0, label, readyState(1, false), null, null)).not.toHaveProperty("verdict");
    expect(queueEntry(0, label, { status: "building", step: "fetching" }, null, blocked)).not.toHaveProperty(
      "verdict",
    );
  });
});

describe("POST /verdict", () => {
  const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n";
  // A branch name no local checkout has, so a refresh goes to the host.
  const meta = { ...readyState(0, false).meta, host: "github" as const, headRef: "no-such-branch-for-verdict" };

  it("answers from the review's state, follows a refresh, and shows in the queue", async () => {
    let merge: MergeSignals = { ci: "passing", failedChecks: [], conflicts: "none" };
    const host: Host = {
      kind: "github",
      fetch: async () => ({ meta: { ...meta, merge }, diffText: DIFF, comments: [] }),
      postReview: async () => ({ url: "" }),
    };
    const server = await startServer([{ host }]);
    const post = (path: string, body?: unknown) =>
      fetch(`${server.url}/api/s/0/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      expect((await post("verdict")).status).toBe(409);

      const { status: _s, rev: _r, ...payload } = readyState(0, false);
      server.sessions[0]!.setPayload(
        {
          ...payload,
          meta: { ...meta, merge },
          files: parseUnifiedDiff(DIFF).files,
          existingComments: [
            { id: "1", path: "a.ts", line: 1, author: "bob", body: "?", resolved: false, reactions: [] },
          ],
        },
        DIFF,
      );

      // No Claude review ran; the open thread blocks. Junk in `dismissed` is dropped, not an error.
      const first = (await (await post("verdict", { dismissed: [0, "x", 1.5] })).json()) as VerdictResponse;
      expect(first.verdict?.level).toBe("blocked");
      expect(first.verdict?.reasons.map((r) => r.kind)).toEqual(["threads", "no-review"]);

      // The refresh refetches comments (now none) and the host's CI result.
      merge = { ...merge, ci: "failing", failedChecks: ["test"] };
      expect((await post("refresh")).status).toBe(200);
      const after = (await (await post("verdict")).json()) as VerdictResponse;
      expect(after.verdict?.reasons.map((r) => r.text)).toEqual([
        "CI is failing: test",
        "Claude review didn't run: this covers only CI, threads and the ticket",
      ]);

      const queue = (await (await fetch(`${server.url}/api/queue`)).json()) as QueueEntry[];
      expect(queue[0]!.verdict).toBe("blocked");
    } finally {
      await server.close();
    }
  });
});

describe("startServer with a queue", () => {
  const fakeHost = (posted: string[], url: string): Host => ({
    kind: "github",
    fetch: async () => {
      throw new Error("not used");
    },
    postReview: async () => {
      posted.push(url);
      return { url };
    },
  });

  it("serves each review under its own slot and tracks submissions", async () => {
    const posted: string[] = [];
    const server = await startServer([
      { host: fakeHost(posted, "https://pr/1"), label: { id: 1, title: "One", author: "a" } },
      { host: fakeHost(posted, "https://pr/2"), label: { id: 2, title: "Two", author: "b" } },
    ]);
    try {
      const { meta, ...rest } = readyState(0, false);
      const { status: _s, rev: _r, ...payload } = rest;
      server.sessions[1]!.setPayload({ ...payload, meta: { ...meta, id: 2, title: "Two!" } }, "");

      const getQueue = async () =>
        (await (await fetch(`${server.url}/api/queue`)).json()) as QueueEntry[];
      const queue = await getQueue();
      expect(queue.map((e) => [e.title, e.status])).toEqual([
        ["One", "fetching"],
        ["Two!", "ready"],
      ]);

      const first = (await (await fetch(`${server.url}/api/s/0/review`)).json()) as { status: string };
      expect(first.status).toBe("building");
      const res = await fetch(`${server.url}/api/s/1/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comments: [], summary: "lgtm", action: "approve" }),
      });
      expect(await res.json()).toEqual({ url: "https://pr/2" });
      expect(posted).toEqual(["https://pr/2"]);

      const after = await getQueue();
      expect(after[1]!.submitted).toBe("https://pr/2");
      expect(after[0]!.submitted).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});

describe("POST /scope", () => {
  const hunk = (path: string, line: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-old\n+${line}\n`;
  // At your review b.ts already looked like this; a.ts changed since.
  const REVIEWED = hunk("a.ts", "first a") + hunk("b.ts", "new b");
  const NOW = hunk("a.ts", "second a") + hunk("b.ts", "new b");

  it("narrows to the hunks new since your last review and restores the groups on the way back", async () => {
    const asked: string[] = [];
    const host: Host = {
      kind: "github",
      fetch: async () => {
        throw new Error("not used");
      },
      diffAt: async (base, sha) => {
        asked.push(`${base}...${sha}`);
        return REVIEWED;
      },
      postReview: async () => ({ url: "" }),
    };
    const server = await startServer([{ host }]);
    try {
      const { status: _s, rev: _r, ...payload } = readyState(0, false);
      const grouping: Grouping = {
        groups: [
          { title: "A", importance: "high", summary: "", hunks: ["a.ts:H0"] },
          { title: "B", importance: "low", summary: "", hunks: ["b.ts:H0"] },
        ],
        ungrouped: [],
      };
      server.sessions[0]!.setPayload(
        {
          ...payload,
          files: parseUnifiedDiff(NOW).files,
          grouping,
          lastReview: { sha: "reviewed", submittedAt: "2026-10-01T00:00:00Z" },
        },
        NOW,
      );

      const scope = async (s: string) =>
        (await (
          await fetch(`${server.url}/api/s/0/scope`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: s }),
          })
        ).json()) as { payload: ReviewPayload };

      const since = (await scope("since-last-review")).payload;
      expect(asked).toEqual(["main...reviewed"]);
      expect(since.diffScope).toBe("since-last-review");
      expect(since.files.map((f) => f.path)).toEqual(["a.ts"]);
      expect(since.grouping.groups.map((g) => g.title)).toEqual(["A"]);

      const full = (await scope("full")).payload;
      expect(full.diffScope).toBe("full");
      expect(full.grouping).toEqual(grouping);
      expect(full.files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    } finally {
      await server.close();
    }
  });
});

describe("GET /file", () => {
  const DIFF =
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2,1 +2,1 @@\n-old\n+new\n";

  it("serves the file at head with the file's hunks, only for files in the diff", async () => {
    const asked: string[] = [];
    const host: Host = {
      kind: "github",
      fetch: async () => {
        throw new Error("not used");
      },
      fileAt: async (path, sha) => {
        asked.push(`${path}@${sha}`);
        return "one\nnew\nthree\n";
      },
      postReview: async () => ({ url: "" }),
    };
    const server = await startServer([{ host }]);
    try {
      const { status: _s, rev: _r, ...payload } = readyState(0, false);
      server.sessions[0]!.setPayload({ ...payload, files: parseUnifiedDiff(DIFF).files }, DIFF);

      const get = (path: string) => fetch(`${server.url}/api/s/0/file?path=${encodeURIComponent(path)}`);
      const res = await get("a.ts");
      expect(await res.json()).toEqual({
        lines: ["one", "new", "three"],
        hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 }],
      });
      await get("a.ts");
      expect(asked).toEqual(["a.ts@abc"]); // cached

      expect((await get("../secrets.txt")).status).toBe(404);
    } finally {
      await server.close();
    }
  });
});

describe("reviewSize", () => {
  it("counts changed lines in required and optional groups apart", () => {
    const files = parseUnifiedDiff(
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n" +
        "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n--- a/pnpm-lock.yaml\n+++ b/pnpm-lock.yaml\n@@ -1,1 +1,2 @@\n-x\n+y\n+z\n",
    ).files;
    const grouping: Grouping = {
      groups: [
        { title: "A", importance: "high", summary: "", hunks: ["a.ts:H0"] },
        { title: "Lockfiles", importance: "low", summary: "", optional: "Lockfile", hunks: ["pnpm-lock.yaml:H0"] },
      ],
      ungrouped: [],
    };
    expect(reviewSize({ files, grouping })).toEqual({ must: 2, optional: 3 });
  });
});

const EMPTY = { comments: [], viewed: [], summary: "", adoptedFindings: [], dismissedFindings: [] };

describe("GET/PUT /state", () => {
  it("keeps drafts and viewed hunks on disk, and drops the drafts once submitted", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "reviewer-store-"));
    const host: Host = {
      kind: "github",
      fetch: async () => {
        throw new Error("not used");
      },
      postReview: async () => ({ url: "https://pr/1" }),
    };
    const open = async () => {
      const server = await startServer([{ host }], 0, { stateDir });
      const { status: _s, rev: _r, ...payload } = readyState(0, false);
      server.sessions[0]!.setPayload({ ...payload, meta: { ...payload.meta, url: "https://pr/1" } }, "");
      const call = (method: string, path: string, body?: unknown) =>
        fetch(`${server.url}/api/s/0/${path}`, {
          method,
          ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
        }).then((r) => r.json());
      return { server, call };
    };

    const first = await open();
    try {
      expect(await first.call("GET", "state")).toEqual({ ...EMPTY, comments: [], viewed: [], summary: "" });
      const saved = {
        comments: [{ path: "a.ts", line: 3, body: "nit" }],
        viewed: ["h1", "h2"],
        summary: "wip",
        adoptedFindings: [0],
        dismissedFindings: [2],
      };
      await first.call("PUT", "state", { ...saved, junk: true });
    } finally {
      await first.server.close();
    }

    // A new run of reviewer on the same PR picks it up again.
    const second = await open();
    try {
      expect(await second.call("GET", "state")).toEqual({
        comments: [{ path: "a.ts", line: 3, body: "nit" }],
        viewed: ["h1", "h2"],
        summary: "wip",
        adoptedFindings: [0],
        dismissedFindings: [2],
      });
      await second.call("POST", "review", { comments: [], summary: "", action: "approve" });
      expect(await second.call("GET", "state")).toEqual({
        ...EMPTY,
        viewed: ["h1", "h2"],
        adoptedFindings: [0],
        dismissedFindings: [2],
      });
    } finally {
      await second.server.close();
    }
  });
});

describe("review memory", () => {
  it("reuses the last run's Claude review and phone test for the same diff, without asking Claude", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "reviewer-memory-"));
    const diffText = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n";
    const files = parseUnifiedDiff(diffText).files;
    const { status: _s, rev: _r, ...payload } = readyState(0, false);
    const meta = { ...payload.meta, url: "https://pr/7", headSha: "new" };
    const review: ArchitectReview = {
      verdict: "issues",
      summary: "1 important",
      findings: [{ path: "a.ts", line: 1, severity: "important", comment: "Breaks.", anchored: true }],
    };
    const memory: Memory = {
      diffs: {},
      phone: { android: { headSha: "old", result: { device: "Pixel", summary: "Works", steps: [] } } },
    };
    memory.architect = { diff: rememberDiff(memory, diffText), review };
    await saveMemory(stateDir, reviewKey(meta), memory);

    const host: Host = {
      kind: "github",
      fetch: async () => {
        throw new Error("not used");
      },
      postReview: async () => ({ url: "" }),
    };
    const server = await startServer([{ host }], 0, { stateDir });
    try {
      const session = server.sessions[0]!;
      await session.loadMemory(meta);
      session.setPayload({ ...payload, meta, files }, diffText);
      await session.startArchitect(diffText, files);
      const call = (path: string, method = "GET") =>
        fetch(`${server.url}/api/s/0/${path}`, { method }).then((r) => r.json());
      expect(await call("architect-review", "POST")).toEqual(review);
      const phone = (await call("phone-test")) as PhoneTestResponse;
      expect(phone.runs).toContainEqual(
        expect.objectContaining({ platform: "android", status: "done", headSha: "old" }),
      );
    } finally {
      await server.close();
    }
  });
});
