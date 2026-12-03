import { describe, it, expect } from "vitest";
import { detectHostFromRemote, pullRank, stackOrder, type PullSummary } from "./index.js";
import type { Runner } from "../util/exec.js";

const noRun: Runner = async () => ({ stdout: "", stderr: "" });

describe("pullRank", () => {
  const base: PullSummary = {
    id: 1,
    title: "t",
    author: "a",
    state: "open",
    reviewRequestedFromMe: false,
    assignedToMe: false,
    createdAt: "2024-01-01T00:00:00Z",
  };
  it("orders review-requested before assigned before other", () => {
    expect(pullRank({ ...base, reviewRequestedFromMe: true, assignedToMe: true })).toBe(0);
    expect(pullRank({ ...base, assignedToMe: true })).toBe(1);
    expect(pullRank(base)).toBe(2);
  });
});

describe("stackOrder", () => {
  const pr = (id: number, headRef: string, baseRef = "main"): PullSummary => ({
    id,
    title: "t",
    author: "a",
    state: "open",
    reviewRequestedFromMe: true,
    assignedToMe: false,
    createdAt: "2024-01-01T00:00:00Z",
    headRef,
    baseRef,
  });
  const ids = (ps: PullSummary[]) => stackOrder(ps).map((p) => p.id);

  it("puts the bottom of a stack first and keeps the stack together", () => {
    const top = pr(3, "c", "b");
    const mid = pr(2, "b", "a");
    const other = pr(9, "x");
    const bottom = pr(1, "a");
    expect(ids([top, other, mid, bottom])).toEqual([1, 2, 3, 9]);
  });

  it("keeps unrelated PRs in their order", () => {
    expect(ids([pr(5, "e"), pr(4, "d"), pr(6, "f")])).toEqual([5, 4, 6]);
  });

  it("treats a PR whose base isn't listed as a stack bottom", () => {
    expect(ids([pr(2, "b", "a"), pr(3, "c", "b")])).toEqual([2, 3]);
  });

  it("survives a branch cycle", () => {
    expect(ids([pr(1, "a", "b"), pr(2, "b", "a")]).sort()).toEqual([1, 2]);
  });
});

describe("detectHostFromRemote", () => {
  it("detects github.com (ssh + https)", async () => {
    expect(await detectHostFromRemote("git@github.com:org/repo.git", noRun)).toBe("github");
    expect(await detectHostFromRemote("https://github.com/org/repo.git", noRun)).toBe("github");
  });

  it("detects GitHub Enterprise .ghe.com without probing", async () => {
    expect(
      await detectHostFromRemote("git@acme.ghe.com:acme/widgets.git", noRun),
    ).toBe("github");
  });

  it("detects github.* enterprise hostnames", async () => {
    expect(await detectHostFromRemote("git@github.acme.com:team/app.git", noRun)).toBe("github");
  });

  it("detects gitlab.com and self-hosted gitlab.*", async () => {
    expect(await detectHostFromRemote("git@gitlab.com:group/repo.git", noRun)).toBe("gitlab");
    expect(await detectHostFromRemote("https://gitlab.example.com/g/r.git", noRun)).toBe("gitlab");
  });

  it("probes the gh CLI for fully custom enterprise domains", async () => {
    const run: Runner = async (cmd) => {
      if (cmd === "gh") {
        return { stdout: "✓ Logged in to git.company.com as alice", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    };
    expect(await detectHostFromRemote("git@git.company.com:team/app.git", run)).toBe("github");
  });

  it("probes the glab CLI when gh doesn't know the host", async () => {
    const run: Runner = async (cmd) => {
      if (cmd === "gh") throw new Error("not logged in");
      if (cmd === "glab") return { stdout: "code.company.com — logged in", stderr: "" };
      return { stdout: "", stderr: "" };
    };
    expect(await detectHostFromRemote("git@code.company.com:team/app.git", run)).toBe("gitlab");
  });

  it("returns null when nothing recognizes the host", async () => {
    expect(await detectHostFromRemote("git@mystery.example:team/app.git", noRun)).toBeNull();
  });
});
