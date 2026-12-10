import { runBytes, type Runner } from "../util/exec.js";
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

/** Reaction content key ↔ GitLab award emoji name. */
const AWARD_NAME: Record<string, string> = {
  "+1": "thumbsup",
  "-1": "thumbsdown",
  laugh: "smile",
  hooray: "tada",
  confused: "confused",
  heart: "heart",
  rocket: "rocket",
  eyes: "eyes",
};

const NAME_AWARD: Record<string, string> = Object.fromEntries(
  Object.entries(AWARD_NAME).map(([k, v]) => [v, k]),
);

interface GlabAward {
  id: number;
  name: string;
  user: { username: string } | null;
}

/** Collapse a note's award list into per-content tallies. Unknown award names pass through. */
function toReactions(awards: GlabAward[], me: string): Reaction[] {
  const byContent = new Map<string, Reaction>();
  for (const a of awards) {
    const content = NAME_AWARD[a.name] ?? a.name;
    const r = byContent.get(content) ?? { content, count: 0, viewerReacted: false };
    r.count += 1;
    if (me && a.user?.username === me) r.viewerReacted = true;
    byContent.set(content, r);
  }
  return [...byContent.values()];
}

interface GlabMr {
  iid: number;
  title: string;
  description: string | null;
  author: { username: string } | null;
  web_url: string;
  source_branch: string;
  target_branch: string;
  sha: string;
  diff_refs: { base_sha: string; head_sha: string; start_sha: string } | null;
  state: string;
  draft?: boolean;
  work_in_progress?: boolean;
  /** The MR's latest pipeline; `project_id` is the fork's for fork MRs. */
  head_pipeline?: { id: number; project_id?: number; status: string } | null;
  /** Only true once GitLab checked the merge (`merge_status` is cannot_be_merged). */
  has_conflicts?: boolean;
  detailed_merge_status?: string;
  merge_status?: string;
}

/** Finished pipeline states; everything else (created, pending, running, manual, …) is still pending. */
const PIPELINE_CI: Record<string, MergeSignals["ci"]> = {
  success: "passing",
  skipped: "passing",
  failed: "failing",
  canceled: "failing",
  canceling: "failing",
};

function glCi(mr: GlabMr): MergeSignals["ci"] {
  const p = mr.head_pipeline;
  if (!p) return "none";
  return PIPELINE_CI[p.status] ?? "pending";
}

/** Merge-check states where GitLab hasn't worked out conflicts yet. */
const MERGE_UNCHECKED = new Set(["unchecked", "checking", "preparing", "cannot_be_merged_recheck"]);

function glConflicts(mr: GlabMr): MergeSignals["conflicts"] {
  if (mr.has_conflicts || mr.detailed_merge_status === "conflict") return "conflicting";
  if ([mr.detailed_merge_status, mr.merge_status].some((s) => s && MERGE_UNCHECKED.has(s))) {
    return "unknown";
  }
  return mr.has_conflicts === false ? "none" : "unknown";
}

/** Map GitLab's state (opened/closed/merged/locked) + draft flag to a normalized state. */
function glState(mr: GlabMr): PullState {
  if (mr.state === "merged") return "merged";
  if (mr.state === "closed" || mr.state === "locked") return "closed";
  return mr.draft || mr.work_in_progress ? "draft" : "open";
}

export class GitLabHost implements Host {
  readonly kind = "gitlab" as const;

  constructor(
    private readonly id: number,
    /** full project path, e.g. group/sub/repo */
    private readonly repo: string,
    private readonly run: Runner,
  ) {}

  private get projectPath(): string {
    return encodeURIComponent(this.repo);
  }

  private async fetchMr(): Promise<GlabMr> {
    const res = await this.run("glab", [
      "api",
      `projects/${this.projectPath}/merge_requests/${this.id}`,
    ]);
    return JSON.parse(res.stdout) as GlabMr;
  }

  async fileAt(path: string, sha: string): Promise<string> {
    const res = await this.run("glab", [
      "api",
      `projects/${this.projectPath}/repository/files/${encodeURIComponent(path)}/raw?ref=${sha}`,
    ]);
    return res.stdout;
  }

  async fetch(): Promise<FetchResult> {
    const mr = await this.fetchMr();
    const diff = await this.run("glab", ["mr", "diff", String(this.id), "-R", this.repo]);

    const meta: PullMeta = {
      host: "gitlab",
      id: mr.iid,
      title: mr.title,
      author: mr.author?.username ?? "unknown",
      url: mr.web_url,
      baseRef: mr.target_branch,
      headRef: mr.source_branch,
      headSha: mr.diff_refs?.head_sha ?? mr.sha,
      state: glState(mr),
      description: mr.description ?? "",
    };
    const [comments, merge] = await Promise.all([this.fetchComments(), this.mergeSignals(mr)]);
    meta.merge = merge;
    return { meta, diffText: diff.stdout, comments };
  }

  /** CI and conflicts from the MR we already loaded; only the failed job names need another call. */
  private async mergeSignals(mr: GlabMr): Promise<MergeSignals> {
    const ci = glCi(mr);
    const failedChecks =
      ci === "failing" && mr.head_pipeline ? await this.failedJobs(mr.head_pipeline) : [];
    return { ci, failedChecks, conflicts: glConflicts(mr) };
  }

  /** Names of the jobs that failed the pipeline (allowed failures don't). Best-effort. */
  private async failedJobs(p: { id: number; project_id?: number }): Promise<string[]> {
    try {
      const project = p.project_id ?? this.projectPath;
      const res = await this.run("glab", [
        "api", `projects/${project}/pipelines/${p.id}/jobs?scope[]=failed&per_page=100`,
      ]);
      const jobs = JSON.parse(res.stdout) as Array<{ name: string; allow_failure?: boolean }>;
      return [...new Set(jobs.filter((j) => !j.allow_failure).map((j) => j.name))];
    } catch {
      return [];
    }
  }

  private async fetchComments(): Promise<ExistingComment[]> {
    try {
      const res = await this.run("glab", [
        "api", "--paginate",
        `projects/${this.projectPath}/merge_requests/${this.id}/discussions`,
      ]);
      const discussions = JSON.parse(res.stdout) as Array<{
        notes: Array<{
          id: number;
          system: boolean;
          body: string;
          author: { username: string } | null;
          resolved?: boolean;
          position: { new_path: string; new_line: number | null } | null;
        }>;
      }>;
      const out: ExistingComment[] = [];
      for (const d of discussions) {
        for (const n of d.notes ?? []) {
          if (n.system || !n.position || !n.position.new_line) continue;
          out.push({
            id: String(n.id),
            path: n.position.new_path,
            line: n.position.new_line,
            author: n.author?.username ?? "unknown",
            body: n.body,
            resolved: n.resolved ?? false,
            reactions: [],
          });
        }
      }
      if (!out.length) return out;
      const me = await this.me();
      await Promise.all(
        out.map(async (c) => {
          c.reactions = toReactions(await this.awards(c.id).catch(() => []), me);
        }),
      );
      return out;
    } catch {
      return [];
    }
  }

  private async me(): Promise<string> {
    return currentLogin("glab", ["api", "user"], this.run, (s) => JSON.parse(s).username);
  }

  private async awards(noteId: string): Promise<GlabAward[]> {
    const res = await this.run("glab", [
      "api", "--paginate",
      `projects/${this.projectPath}/merge_requests/${this.id}/notes/${noteId}/award_emoji`,
    ]);
    return JSON.parse(res.stdout) as GlabAward[];
  }

  async fetchImage(url: string): Promise<{ body: Uint8Array } | null> {
    // Uploads (`/uploads/<secret>/<file>`) need auth on private projects; the
    // API serves them to the CLI's token.
    const m = new URL(url).pathname.match(/\/uploads\/([0-9a-f]{32})\/([^/]+)$/);
    if (!m) return null;
    const body = await runBytes("glab", [
      "api", `projects/${this.projectPath}/uploads/${m[1]}/${m[2]}`,
    ]);
    return { body };
  }

  async toggleReaction(commentId: string, content: string, remove: boolean): Promise<Reaction[]> {
    const name = AWARD_NAME[content] ?? content;
    const base = `projects/${this.projectPath}/merge_requests/${this.id}/notes/${commentId}/award_emoji`;
    const me = await this.me();
    if (remove) {
      const mine = (await this.awards(commentId)).find(
        (a) => a.name === name && a.user?.username === me,
      );
      if (mine) {
        await this.run("glab", ["api", "--method", "DELETE", `${base}/${mine.id}`]);
      }
    } else {
      await this.run("glab", ["api", "--method", "POST", base, "-f", `name=${name}`]);
    }
    return toReactions(await this.awards(commentId), me);
  }

  async postReview(
    comments: ReviewComment[],
    summary: string,
    action: ReviewAction,
  ): Promise<{ url: string }> {
    const mr = await this.fetchMr();
    const refs = mr.diff_refs;
    if (!refs) throw new Error("GitLab MR has no diff_refs; cannot anchor inline comments.");

    const base = `projects/${this.projectPath}/merge_requests/${this.id}`;

    for (const c of comments) {
      await this.run("glab", [
        "api", "--method", "POST", `${base}/discussions`,
        "-f", `body=${c.body}`,
        "-f", "position[position_type]=text",
        "-f", `position[base_sha]=${refs.base_sha}`,
        "-f", `position[head_sha]=${refs.head_sha}`,
        "-f", `position[start_sha]=${refs.start_sha}`,
        "-f", `position[new_path]=${c.path}`,
        "-f", `position[new_line]=${c.line}`,
      ]);
    }

    if (summary.trim()) {
      await this.run("glab", [
        "api", "--method", "POST", `${base}/notes`, "-f", `body=${summary}`,
      ]);
    }

    // GitLab has no single "review event": approve/unapprove are separate endpoints.
    if (action === "approve") {
      await this.run("glab", ["api", "--method", "POST", `${base}/approve`]);
    } else if (action === "request_changes") {
      // Closest analog: remove any existing approval (best-effort).
      await this.run("glab", ["api", "--method", "POST", `${base}/unapprove`]).catch(() => {});
    }

    return { url: mr.web_url };
  }
}

/** Resolve the full project path for the current directory from the origin remote. */
export async function gitlabRepoFromCwd(run: Runner): Promise<string> {
  const remote = await run("git", ["remote", "get-url", "origin"]);
  return projectPathFromRemote(remote.stdout.trim());
}

export function projectPathFromRemote(remote: string): string {
  // git@gitlab.com:group/sub/repo.git, https://gitlab.com/group/sub/repo.git,
  // or ssh://git@gitlab.example.com:22222/group/repo.git (the port isn't part of the path)
  const cleaned = remote.replace(/\.git$/, "");
  const ssh = cleaned.match(/^[^@/]+@[^:/]+:(.+)$/);
  if (ssh) return ssh[1]!;
  try {
    const u = new URL(cleaned);
    return u.pathname.replace(/^\//, "");
  } catch {
    return cleaned;
  }
}
