export type HostKind = "github" | "gitlab" | "local";

/** Normalized PR/MR lifecycle state. */
export type PullState = "open" | "draft" | "merged" | "closed";

/** What the host itself says about merging the PR/MR. */
export interface MergeSignals {
  /** CI on the head commit. "none": no checks or pipeline configured. */
  ci: "passing" | "failing" | "pending" | "none";
  /** Names of the failed checks or jobs, for the reason line; empty unless `ci` is "failing". */
  failedChecks: string[];
  /** Whether the branch merges into the base. "unknown" while the host is still working it out. */
  conflicts: "none" | "conflicting" | "unknown";
}

export interface PullMeta {
  host: HostKind;
  /** PR number (GitHub) or MR iid (GitLab) */
  id: number;
  title: string;
  author: string;
  url: string;
  baseRef: string;
  headRef: string;
  /** Head commit SHA — needed to anchor inline comments */
  headSha: string;
  state: PullState;
  /** PR/MR description as markdown; "" when there is none. */
  description: string;
  /** CI and conflicts as the host reports them; absent for local reviews or when it couldn't be read. */
  merge?: MergeSignals;
}

/** A drafted inline comment, anchored to a line in the new (right) side of the diff. */
export interface ReviewComment {
  path: string;
  /** 1-based line number in the new file */
  line: number;
  body: string;
}

/** The verdict attached to a submitted review. */
export type ReviewAction = "comment" | "approve" | "request_changes";

/** An emoji reaction tally on a comment. */
export interface Reaction {
  /** GitHub-style key: "+1" | "-1" | "laugh" | "hooray" | "confused" | "heart" | "rocket" | "eyes" */
  content: string;
  count: number;
  viewerReacted: boolean;
}

/** An existing inline comment already on the PR/MR, anchored to a new-side line. */
export interface ExistingComment {
  /** Provider comment id — the reaction subject. */
  id: string;
  path: string;
  /** 1-based line in the new file */
  line: number;
  author: string;
  body: string;
  /** Whether the review thread this comment belongs to is resolved. */
  resolved: boolean;
  reactions: Reaction[];
}

/** Whether the review shows the whole PR/MR or just the hunks new since the reviewer's last review. */
export type DiffScope = "full" | "since-last-review";

export interface FetchResult {
  meta: PullMeta;
  /** Raw unified diff text */
  diffText: string;
  /** Inline comments already left by reviewers */
  comments: ExistingComment[];
}

export interface Host {
  kind: HostKind;
  fetch(): Promise<FetchResult>;
  /** The PR/MR diff as it looked at `sha` (e.g. your last reviewed commit), against `baseRef`. */
  diffAt?(baseRef: string, sha: string): Promise<string>;
  postReview(
    comments: ReviewComment[],
    summary: string,
    action: ReviewAction,
  ): Promise<{ url: string }>;
  /** Content of `path` at `sha` on the PR/MR's side, for showing unchanged lines around a hunk. */
  fileAt?(path: string, sha: string): Promise<string>;
  /** The current user's most recent submitted review (GitHub only), or null/undefined if unsupported/none. */
  getLastReview?(): Promise<{ sha: string; submittedAt: string } | null>;
  /**
   * Download an image from the PR/MR description with the CLI's credentials.
   * Returns null when the URL isn't one this host serves.
   */
  fetchImage?(url: string): Promise<{ body: Uint8Array; type?: string } | null>;
  /** Add or remove an emoji reaction on an existing comment; returns the comment's updated reactions. */
  toggleReaction?(commentId: string, content: string, remove: boolean): Promise<Reaction[]>;
}

/** Where the PR/MR lives, resolved from a URL or the local repo remote. */
export interface Target {
  host: HostKind;
  id: number;
  /** owner/repo (GitHub) or full project path (GitLab), if known from a URL */
  repo?: string;
}
