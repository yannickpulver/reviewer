import type { Runner } from "../util/exec.js";
import { currentLogin } from "./index.js";
import type {
  ExistingComment,
  FetchResult,
  Host,
  MergeSignals,
  PullMeta,
  PullState,
  Reaction,
  ReviewAction,
  ReviewComment,
} from "./types.js";

const GH_EVENT: Record<ReviewAction, string> = {
  comment: "COMMENT",
  approve: "APPROVE",
  request_changes: "REQUEST_CHANGES",
};

/** GraphQL ReactionContent enum ↔ the REST-style content keys used across the app. */
const GQL_REACTION: Record<string, string> = {
  THUMBS_UP: "+1",
  THUMBS_DOWN: "-1",
  LAUGH: "laugh",
  HOORAY: "hooray",
  CONFUSED: "confused",
  HEART: "heart",
  ROCKET: "rocket",
  EYES: "eyes",
};

const REACTION_GQL: Record<string, string> = Object.fromEntries(
  Object.entries(GQL_REACTION).map(([k, v]) => [v, k]),
);

const REACTION_GROUPS_SELECTION = "reactionGroups{ content viewerHasReacted reactions{ totalCount } }";

interface GqlReactionGroup {
  content: string;
  viewerHasReacted: boolean;
  reactions: { totalCount: number };
}

function toReactions(groups: GqlReactionGroup[] | null | undefined): Reaction[] {
  return (groups ?? [])
    .filter((g) => g.reactions.totalCount > 0)
    .map((g) => ({
      content: GQL_REACTION[g.content] ?? g.content.toLowerCase(),
      count: g.reactions.totalCount,
      viewerReacted: g.viewerHasReacted,
    }));
}

/** Map gh's state (OPEN/CLOSED/MERGED) + draft flag to a normalized state. */
function ghState(v: { state: string; isDraft: boolean }): PullState {
  const s = (v.state ?? "").toUpperCase();
  if (s === "MERGED") return "merged";
  if (s === "CLOSED") return "closed";
  return v.isDraft ? "draft" : "open";
}

/**
 * One entry of `statusCheckRollup`: a CheckRun (`name`, `status`, `conclusion`)
 * or a commit StatusContext (`context`, `state`).
 */
interface GhCheck {
  name?: string;
  status?: string;
  conclusion?: string | null;
  context?: string;
  state?: string;
}

/** CheckRun conclusions and StatusContext states that mean the check failed. */
const GH_FAILED = new Set([
  "FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR",
]);

/** Passed, failed or still running. SKIPPED and NEUTRAL count as passed, like GitHub's merge box. */
function checkOutcome(c: GhCheck): "passed" | "failed" | "pending" {
  if (c.status && c.status !== "COMPLETED") return "pending";
  const result = (c.conclusion || c.state || "").toUpperCase();
  if (GH_FAILED.has(result)) return "failed";
  if (!result || result === "PENDING" || result === "EXPECTED") return "pending";
  return "passed";
}

function ghCi(checks: GhCheck[]): Pick<MergeSignals, "ci" | "failedChecks"> {
  const failed = checks
    .filter((c) => checkOutcome(c) === "failed")
    .map((c) => c.name ?? c.context ?? "unnamed check");
  if (failed.length) return { ci: "failing", failedChecks: [...new Set(failed)] };
  if (checks.some((c) => checkOutcome(c) === "pending")) return { ci: "pending", failedChecks: [] };
  return { ci: checks.length ? "passing" : "none", failedChecks: [] };
}

/** GitHub computes `mergeable` lazily, so UNKNOWN right after a push is normal. */
function ghConflicts(mergeable: string | undefined): MergeSignals["conflicts"] {
  if (mergeable === "MERGEABLE") return "none";
  if (mergeable === "CONFLICTING") return "conflicting";
  return "unknown";
}

interface GhView {
  number: number;
  title: string;
  body: string | null;
  author: { login: string } | null;
  url: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  state: string;
  isDraft: boolean;
}

export class GitHubHost implements Host {
  readonly kind = "github" as const;

  /** Enterprise host, if any (e.g. "acme.ghe.com"); undefined for github.com. */
  private readonly apiHost: string | undefined;
  /** "owner/repo" without host, for `gh api` paths. */
  private readonly ownerRepo: string;

  constructor(
    private readonly id: number,
    /** [host/]owner/repo — host present for Enterprise */
    private readonly repo: string,
    private readonly run: Runner,
  ) {
    const segs = repo.split("/");
    if (segs.length > 2 || (segs[0] && segs[0].includes("."))) {
      this.apiHost = segs[0];
      this.ownerRepo = segs.slice(1).join("/");
    } else {
      this.apiHost = undefined;
      this.ownerRepo = repo;
    }
  }

  /** Args to target the right host for `gh api`. */
  private hostArgs(): string[] {
    return this.apiHost ? ["--hostname", this.apiHost] : [];
  }

  async fetch(): Promise<FetchResult> {
    const view = await this.run("gh", [
      "pr", "view", String(this.id),
      "--repo", this.repo,
      "--json", "number,title,body,author,url,baseRefName,headRefName,headRefOid,state,isDraft",
    ]);
    const v = JSON.parse(view.stdout) as GhView;

    const meta: PullMeta = {
      host: "github",
      id: v.number,
      title: v.title,
      author: v.author?.login ?? "unknown",
      url: v.url,
      baseRef: v.baseRefName,
      headRef: v.headRefName,
      headSha: v.headRefOid,
      state: ghState(v),
      description: v.body ?? "",
    };

    const [diff, comments, merge] = await Promise.all([
      this.run("gh", ["pr", "diff", String(this.id), "--repo", this.repo]),
      this.fetchComments(),
      this.fetchMergeSignals(),
    ]);
    if (merge) meta.merge = merge;
    return { meta, diffText: diff.stdout, comments };
  }

  /**
   * CI and conflicts, in a call of their own: the check rollup can fail
   * (token without checks access, older GHE), and that must not fail the review.
   */
  private async fetchMergeSignals(): Promise<MergeSignals | undefined> {
    try {
      const res = await this.run("gh", [
        "pr", "view", String(this.id),
        "--repo", this.repo,
        "--json", "mergeable,statusCheckRollup",
      ]);
      const v = JSON.parse(res.stdout) as { mergeable?: string; statusCheckRollup?: GhCheck[] | null };
      return { ...ghCi(v.statusCheckRollup ?? []), conflicts: ghConflicts(v.mergeable) };
    } catch {
      return undefined;
    }
  }

  async diffAt(baseRef: string, sha: string): Promise<string> {
    // Three dots diff from the merge base, so this is the PR's own diff at
    // `sha`: later merges of the base don't leak in, rebases don't matter.
    const res = await this.run("gh", [
      "api", ...this.hostArgs(),
      "-H", "Accept: application/vnd.github.v3.diff",
      `repos/${this.ownerRepo}/compare/${encodeURIComponent(baseRef)}...${sha}`,
    ]);
    return res.stdout;
  }

  async fileAt(path: string, sha: string): Promise<string> {
    const res = await this.run("gh", [
      "api", ...this.hostArgs(),
      "-H", "Accept: application/vnd.github.raw",
      `repos/${this.ownerRepo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`,
    ]);
    return res.stdout;
  }

  /** The current user's latest submitted (non-pending) review, or null if none/unavailable. */
  async getLastReview(): Promise<{ sha: string; submittedAt: string } | null> {
    const me = await currentLogin("gh", ["api", "user", "--jq", ".login", ...this.hostArgs()], this.run);
    if (!me) return null;
    try {
      const res = await this.run("gh", [
        "api", ...this.hostArgs(), "--paginate",
        `repos/${this.ownerRepo}/pulls/${this.id}/reviews`,
      ]);
      const reviews = JSON.parse(res.stdout) as Array<{
        user: { login: string } | null;
        state: string;
        commit_id: string;
        submitted_at: string | null;
      }>;
      const mine = reviews.filter(
        (r) => r.user?.login === me && r.state !== "PENDING" && r.submitted_at,
      );
      if (!mine.length) return null;
      mine.sort(
        (a, b) => new Date(b.submitted_at!).getTime() - new Date(a.submitted_at!).getTime(),
      );
      return { sha: mine[0]!.commit_id, submittedAt: mine[0]!.submitted_at! };
    } catch {
      return null;
    }
  }

  private async fetchComments(): Promise<ExistingComment[]> {
    const [owner, repo] = this.ownerRepo.split("/");
    const query = `
      query($owner:String!,$repo:String!,$num:Int!){
        repository(owner:$owner,name:$repo){
          pullRequest(number:$num){
            reviewThreads(first:100){
              nodes{
                isResolved
                comments(first:100){
                  nodes{ id path line originalLine author{login} body ${REACTION_GROUPS_SELECTION} }
                }
              }
            }
          }
        }
      }`;
    try {
      const res = await this.run("gh", [
        "api", ...this.hostArgs(), "graphql",
        "-f", `query=${query}`,
        "-F", `owner=${owner}`,
        "-F", `repo=${repo}`,
        "-F", `num=${this.id}`,
      ]);
      const parsed = JSON.parse(res.stdout) as {
        data?: {
          repository?: {
            pullRequest?: {
              reviewThreads?: {
                nodes: Array<{
                  isResolved: boolean;
                  comments: {
                    nodes: Array<{
                      id: string;
                      path: string;
                      line: number | null;
                      originalLine: number | null;
                      author: { login: string } | null;
                      body: string;
                      reactionGroups: GqlReactionGroup[] | null;
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };
      const threads = parsed.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
      const out: ExistingComment[] = [];
      for (const t of threads) {
        for (const c of t.comments.nodes) {
          const line = c.line ?? c.originalLine ?? 0;
          if (line <= 0) continue;
          out.push({
            id: c.id,
            path: c.path,
            line,
            author: c.author?.login ?? "unknown",
            body: c.body,
            resolved: t.isResolved,
            reactions: toReactions(c.reactionGroups),
          });
        }
      }
      return out;
    } catch {
      return []; // comments are best-effort; never block the review
    }
  }

  /** The API-rendered description; its image URLs are signed and expire after 5 minutes. */
  private bodyHtml: { at: number; html: Promise<string> } | null = null;

  private renderedBody(): Promise<string> {
    if (!this.bodyHtml || Date.now() - this.bodyHtml.at > 4 * 60_000) {
      const html = this.run("gh", [
        "api", ...this.hostArgs(),
        "-H", "Accept: application/vnd.github.html+json",
        `repos/${this.ownerRepo}/pulls/${this.id}`,
        "--jq", ".body_html",
      ]).then((r) => r.stdout);
      this.bodyHtml = { at: Date.now(), html };
      html.catch(() => (this.bodyHtml = null));
    }
    return this.bodyHtml.html;
  }

  async fetchImage(url: string): Promise<{ body: Uint8Array; type?: string } | null> {
    // Attachments on private repos (and on GHE) don't load with a token. The
    // rendered description carries a signed URL for each, named after the
    // attachment's id. Other images load directly.
    const u = new URL(url);
    if (u.hostname !== (this.apiHost ?? "github.com")) return null;
    const id = u.pathname.split("/").pop();
    if (!id) return null;
    const signed = [...(await this.renderedBody()).matchAll(/src="([^"]+)"/g)]
      .map((m) => m[1]!.replaceAll("&amp;", "&"))
      .find((src) => src.includes(id));
    if (!signed) return null;
    const res = await fetch(signed);
    if (!res.ok) throw new Error(`Image request failed (${res.status})`);
    return {
      body: new Uint8Array(await res.arrayBuffer()),
      type: res.headers.get("content-type") ?? undefined,
    };
  }

  async toggleReaction(commentId: string, content: string, remove: boolean): Promise<Reaction[]> {
    const gql = REACTION_GQL[content];
    if (!gql) throw new Error(`Unsupported reaction: ${content}`);
    const field = remove ? "removeReaction" : "addReaction";
    const query = `
      mutation($id:ID!,$content:ReactionContent!){
        ${field}(input:{subjectId:$id,content:$content}){
          subject{ ... on PullRequestReviewComment { ${REACTION_GROUPS_SELECTION} } }
        }
      }`;
    const res = await this.run("gh", [
      "api", ...this.hostArgs(), "graphql",
      "-f", `query=${query}`,
      "-F", `id=${commentId}`,
      "-f", `content=${gql}`,
    ]);
    const parsed = JSON.parse(res.stdout) as {
      data?: Record<string, { subject?: { reactionGroups?: GqlReactionGroup[] | null } | null } | undefined>;
    };
    return toReactions(parsed.data?.[field]?.subject?.reactionGroups);
  }

  async postReview(
    comments: ReviewComment[],
    summary: string,
    action: ReviewAction,
  ): Promise<{ url: string }> {
    const view = await this.run("gh", [
      "pr", "view", String(this.id), "--repo", this.repo, "--json", "headRefOid",
    ]);
    const headSha = (JSON.parse(view.stdout) as { headRefOid: string }).headRefOid;

    const body = {
      commit_id: headSha,
      body: summary,
      event: GH_EVENT[action],
      comments: comments.map((c) => ({
        path: c.path,
        line: c.line,
        side: "RIGHT",
        body: c.body,
      })),
    };

    const res = await this.run(
      "gh",
      [
        "api",
        ...this.hostArgs(),
        "--method", "POST",
        `repos/${this.ownerRepo}/pulls/${this.id}/reviews`,
        "--input", "-",
      ],
      JSON.stringify(body),
    );
    const out = JSON.parse(res.stdout) as { html_url?: string };
    const base = `https://${this.apiHost ?? "github.com"}`;
    return { url: out.html_url ?? `${base}/${this.ownerRepo}/pull/${this.id}` };
  }
}

/** Resolve owner/repo for the current directory via gh. */
export async function githubRepoFromCwd(run: Runner): Promise<string> {
  const res = await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  return res.stdout.trim();
}
