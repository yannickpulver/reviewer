import { runCommand, type Runner } from "../util/exec.js";
import { parseInput } from "./detect.js";
import { GitHubHost, githubRepoFromCwd } from "./github.js";
import { GitLabHost, projectPathFromRemote } from "./gitlab.js";
import { LocalHost, defaultBase } from "./local.js";
import type { Host, HostKind, PullState, Target } from "./types.js";

export type { Host, HostKind, PullMeta, ReviewComment, FetchResult } from "./types.js";

/** Lightweight open PR/MR entry for the picker. */
export interface PullSummary {
  id: number;
  title: string;
  author: string;
  state: PullState;
  /** Whether the current user is a requested reviewer of this PR/MR. */
  reviewRequestedFromMe: boolean;
  /** Whether the current user is an assignee of this PR/MR. */
  assignedToMe: boolean;
  /** ISO creation timestamp. */
  createdAt: string;
  /** Lines added in the PR/MR, or undefined when the host didn't report it. */
  additions?: number;
  /** Lines removed in the PR/MR, or undefined when the host didn't report it. */
  deletions?: number;
  /** Source branch. */
  headRef?: string;
  /** Target branch; another PR's headRef when this PR is stacked on it. */
  baseRef?: string;
}

/** Resolve a Host implementation from a CLI argument (PR/MR number or URL). */
export async function resolveHost(input: string, run: Runner = runCommand): Promise<Host> {
  const parsed = parseInput(input);

  if (parsed.kind === "url") {
    return makeHost(parsed.target, run);
  }

  // Bare number: detect host from the local origin remote.
  let remote: string;
  try {
    remote = (await run("git", ["remote", "get-url", "origin"])).stdout.trim();
  } catch {
    throw new Error(
      "No git origin remote found. Run inside the repo, or pass a full PR/MR URL.",
    );
  }
  const host = await detectHostFromRemote(remote, run);
  if (host === "github") {
    const repo = ghQualify(hostnameFromRemote(remote), await githubRepoFromCwd(run));
    return new GitHubHost(parsed.id, repo, run);
  }
  if (host === "gitlab") {
    return new GitLabHost(parsed.id, projectPathFromRemote(remote), run);
  }
  throw new Error(
    `Could not tell if "${remote}" is GitHub or GitLab. Pass a full PR/MR URL instead.`,
  );
}

/** Resolve the host kind and repo path from the local origin remote. */
async function resolveRepoFromRemote(
  run: Runner,
): Promise<{ host: HostKind; repo: string }> {
  let remote: string;
  try {
    remote = (await run("git", ["remote", "get-url", "origin"])).stdout.trim();
  } catch {
    throw new Error(
      "No git origin remote found. Run inside the repo, or pass a PR/MR number or URL.",
    );
  }
  const host = await detectHostFromRemote(remote, run);
  if (host === "github") {
    return { host, repo: ghQualify(hostnameFromRemote(remote), await githubRepoFromCwd(run)) };
  }
  if (host === "gitlab") {
    return { host, repo: projectPathFromRemote(remote) };
  }
  throw new Error(
    `Could not tell if "${remote}" is GitHub or GitLab. Pass a PR/MR URL instead.`,
  );
}

/** Build a Host for a known kind/id/repo (e.g. a pick from the open-PR list). */
export function hostForId(
  kind: HostKind,
  id: number,
  repo: string,
  run: Runner = runCommand,
): Host {
  return kind === "github"
    ? new GitHubHost(id, repo, run)
    : new GitLabHost(id, repo, run);
}

/** Build a Host for the current local branch, resolving the base if not given. */
export async function makeLocalHost(
  base: string | undefined,
  run: Runner = runCommand,
): Promise<Host> {
  return new LocalHost(base ?? (await defaultBase(run)), run);
}

/** List open PRs/MRs for the repo of the current directory (no argument given). */
export async function listOpenPulls(
  run: Runner = runCommand,
): Promise<{ host: HostKind; repo: string; pulls: PullSummary[] }> {
  const { host, repo } = await resolveRepoFromRemote(run);
  const pulls =
    host === "github"
      ? await listGitHubPulls(repo, run)
      : await listGitLabPulls(repo, run);
  // Stable sort into buckets: review-requested-from-me, then assigned-to-me, then the rest.
  pulls.sort((a, b) => pullRank(a) - pullRank(b));
  return { host, repo, pulls };
}

/**
 * Order stacked PRs/MRs bottom-first and keep each stack together: a PR whose
 * base is another listed PR's head comes right after it. Unrelated PRs keep
 * their order.
 */
export function stackOrder(pulls: PullSummary[]): PullSummary[] {
  const byHead = new Map(pulls.filter((p) => p.headRef).map((p) => [p.headRef!, p]));
  const parentOf = (p: PullSummary) => (p.baseRef ? byHead.get(p.baseRef) : undefined);
  const done = new Set<PullSummary>();
  const out: PullSummary[] = [];
  const emit = (p: PullSummary) => {
    if (done.has(p)) return;
    done.add(p);
    out.push(p);
    for (const child of pulls) if (parentOf(child) === p) emit(child);
  };
  for (const p of pulls) {
    let root = p;
    const seen = new Set([root]);
    for (let up = parentOf(root); up && !seen.has(up); up = parentOf(up)) {
      seen.add(up);
      root = up;
    }
    emit(root);
  }
  return out;
}

/** Bucket rank for the picker: lower sorts first. */
export function pullRank(p: PullSummary): number {
  if (p.reviewRequestedFromMe) return 0;
  if (p.assignedToMe) return 1;
  return 2;
}

async function listGitHubPulls(repo: string, run: Runner): Promise<PullSummary[]> {
  // Enterprise repos are qualified as `host/owner/repo`; `gh api user` must
  // target that host or it returns the default github.com identity instead.
  const host = ghHostFromRepo(repo);
  const userArgs = ["api", "user", "--jq", ".login"];
  if (host) userArgs.push("--hostname", host);
  const [res, me] = await Promise.all([
    run("gh", [
      "pr", "list", "--repo", repo, "--state", "open",
      "--json", "number,title,author,isDraft,reviewRequests,assignees,createdAt,additions,deletions,headRefName,baseRefName",
    ]),
    currentLogin("gh", userArgs, run),
  ]);
  const raw = JSON.parse(res.stdout) as Array<{
    number: number;
    title: string;
    author: { login: string } | null;
    isDraft: boolean;
    reviewRequests: Array<{ login?: string }> | null;
    assignees: Array<{ login?: string }> | null;
    createdAt: string;
    additions?: number;
    deletions?: number;
    headRefName?: string;
    baseRefName?: string;
  }>;
  return raw.map((p) => ({
    id: p.number,
    title: p.title,
    author: p.author?.login ?? "unknown",
    state: p.isDraft ? "draft" : "open",
    reviewRequestedFromMe: !!me && (p.reviewRequests ?? []).some((r) => r.login === me),
    assignedToMe: !!me && (p.assignees ?? []).some((a) => a.login === me),
    createdAt: p.createdAt,
    additions: p.additions,
    deletions: p.deletions,
    headRef: p.headRefName,
    baseRef: p.baseRefName,
  }));
}

async function listGitLabPulls(repo: string, run: Runner): Promise<PullSummary[]> {
  const [res, me, stats] = await Promise.all([
    run("glab", [
      "api",
      `projects/${encodeURIComponent(repo)}/merge_requests?state=opened&per_page=100`,
    ]),
    currentLogin("glab", ["api", "user"], run, (s) => JSON.parse(s).username),
    gitLabDiffStats(repo, run),
  ]);
  const raw = JSON.parse(res.stdout) as Array<{
    iid: number;
    title: string;
    author: { username: string } | null;
    reviewers?: Array<{ username: string }> | null;
    assignees?: Array<{ username: string }> | null;
    draft?: boolean;
    work_in_progress?: boolean;
    created_at: string;
    source_branch?: string;
    target_branch?: string;
  }>;
  return raw.map((m) => ({
    id: m.iid,
    title: m.title,
    author: m.author?.username ?? "unknown",
    state: m.draft || m.work_in_progress ? "draft" : "open",
    reviewRequestedFromMe: !!me && (m.reviewers ?? []).some((r) => r.username === me),
    assignedToMe: !!me && (m.assignees ?? []).some((a) => a.username === me),
    createdAt: m.created_at,
    headRef: m.source_branch,
    baseRef: m.target_branch,
    ...(stats.get(m.iid) ?? {}),
  }));
}

/**
 * Per-MR line counts, keyed by iid. The REST list endpoint omits diff stats, so
 * they come from GraphQL; failures degrade to no counts rather than no listing.
 */
async function gitLabDiffStats(
  repo: string,
  run: Runner,
): Promise<Map<number, { additions: number; deletions: number }>> {
  const query = `query($p:ID!){
    project(fullPath:$p){
      mergeRequests(state:opened,first:100){
        nodes{ iid diffStatsSummary{ additions deletions } }
      }
    }
  }`;
  const stats = new Map<number, { additions: number; deletions: number }>();
  try {
    const res = await run("glab", ["api", "graphql", "-f", `query=${query}`, "-f", `p=${repo}`]);
    const parsed = JSON.parse(res.stdout) as {
      data?: {
        project?: {
          mergeRequests?: {
            nodes: Array<{
              iid: string;
              diffStatsSummary?: { additions: number; deletions: number } | null;
            }>;
          };
        };
      };
    };
    for (const n of parsed.data?.project?.mergeRequests?.nodes ?? []) {
      if (n.diffStatsSummary) {
        stats.set(Number(n.iid), {
          additions: n.diffStatsSummary.additions,
          deletions: n.diffStatsSummary.deletions,
        });
      }
    }
  } catch {
    // Older GitLab or a GraphQL hiccup: show the list without line counts.
  }
  return stats;
}

/** Resolve the authenticated user's login; returns "" if unavailable. */
export async function currentLogin(
  cli: "gh" | "glab",
  args: string[],
  run: Runner,
  parse: (stdout: string) => string = (s) => s,
): Promise<string> {
  try {
    return parse((await run(cli, args)).stdout).trim();
  } catch {
    return "";
  }
}

function makeHost(target: Target, run: Runner): Host {
  if (!target.repo) throw new Error("Internal: URL target missing repo path.");
  return target.host === "github"
    ? new GitHubHost(target.id, target.repo, run)
    : new GitLabHost(target.id, target.repo, run);
}

/**
 * Detect whether a remote points at GitHub or GitLab. Uses hostname heuristics
 * (incl. GitHub Enterprise `.ghe.com` / `github.*` and self-hosted `gitlab.*`),
 * then falls back to probing the authenticated `gh`/`glab` CLIs for fully custom
 * Enterprise domains (e.g. `git.company.com`).
 */
export async function detectHostFromRemote(
  remote: string,
  run: Runner,
): Promise<HostKind | null> {
  const name = hostnameFromRemote(remote).toLowerCase();
  if (!name) return null;

  if (name.includes("gitlab")) return "gitlab";
  if (
    name === "github.com" ||
    name.includes("github") ||
    name.endsWith(".ghe.com") ||
    name.includes(".ghe.")
  ) {
    return "github";
  }

  // Custom Enterprise domain: ask the authenticated CLIs which one owns this host.
  if (await cliKnowsHost("gh", run, name)) return "github";
  if (await cliKnowsHost("glab", run, name)) return "gitlab";
  return null;
}

async function cliKnowsHost(cli: "gh" | "glab", run: Runner, name: string): Promise<boolean> {
  try {
    const { stdout, stderr } = await run(cli, ["auth", "status"]);
    return `${stdout}\n${stderr}`.toLowerCase().includes(name);
  } catch {
    return false;
  }
}

/** Qualify a GitHub repo ref with its host for non-public (Enterprise) hosts. */
function ghQualify(host: string, nameWithOwner: string): string {
  return host && host.toLowerCase() !== "github.com"
    ? `${host}/${nameWithOwner}`
    : nameWithOwner;
}

/** Extract the Enterprise host from a `host/owner/repo` ref, else "" for github.com. */
function ghHostFromRepo(repo: string): string {
  const parts = repo.split("/");
  return parts.length >= 3 ? parts[0]! : "";
}

/** Extract the hostname from an scp-style (`user@host:path`) or URL remote. */
function hostnameFromRemote(remote: string): string {
  const scp = remote.match(/^[^@/]+@([^:/]+):/);
  if (scp) return scp[1]!;
  try {
    return new URL(remote).hostname;
  } catch {
    const bare = remote.match(/^([^:/]+):/);
    return bare ? bare[1]! : "";
  }
}
