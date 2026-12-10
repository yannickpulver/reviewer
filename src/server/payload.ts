import type { DiffFile } from "../diff/types.js";
import type { Grouping } from "../group/types.js";
import type {
  DiffScope,
  ExistingComment,
  PullMeta,
  ReviewAction,
  ReviewComment,
} from "../host/types.js";
import type { RefreshSource } from "../refresh/localDiff.js";
import type { LineMap } from "../refresh/remap.js";
import type { MergeLevel, MergeVerdict } from "../review/mergeVerdict.js";
import type { PhoneTest, Platform } from "../review/phoneTest.js";

/** Everything the UI needs to render a review. Sent by GET /api/review. */
export interface ReviewPayload {
  meta: PullMeta;
  files: DiffFile[];
  grouping: Grouping;
  /** Inline comments already on the PR/MR */
  existingComments: ExistingComment[];
  /** Whether the diff covers the whole PR/MR or just the changes since the reviewer's last review. */
  diffScope: DiffScope;
  /** Your latest submitted review of this PR/MR, which POST /scope can diff from. */
  lastReview?: LastReview;
  /** Whether the host supports POST /api/react. */
  reactionsSupported: boolean;
  /** True when the architect review was started alongside grouping (--architect). */
  architectStarted?: boolean;
  /** True when the Jira ticket check runs alongside grouping; POST /ac-check returns it. */
  acCheckStarted?: boolean;
  /** True while `grouping` is only a fallback and the real one is still being computed. */
  groupingPending?: boolean;
  /** Bumped on every refresh; 0 for the original review. */
  rev: number;
  /** Result of the most recent refresh, if any. */
  refresh?: RefreshSummary;
}

/** What a refresh changed, relative to the review it replaced. */
export interface RefreshSummary {
  /**
   * Whether the refreshed diff came from the local worktree or the host;
   * "memory" when the review picked up from an earlier run on startup.
   */
  source: RefreshSource | "memory";
  /** Local commits not yet in the PR/MR head — inline comments can't be posted while > 0. */
  ahead: number;
  hunksUnchanged: number;
  hunksChanged: number;
  hunksNew: number;
  /** Architect findings whose line is gone — likely fixed. */
  findingsStale: number;
  /** Existing PR/MR comments that no longer anchor to a diff line. */
  existingDetached: number;
}

/** Response of POST /api/refresh. */
export interface RefreshResponse {
  payload: ReviewPayload;
  /** Lets the UI move its drafted comments onto the refreshed diff. */
  lineMap: LineMap;
  summary: RefreshSummary;
}

export interface LastReview {
  /** Commit the review was submitted on. */
  sha: string;
  submittedAt: string;
}

/** Body of POST /scope: which diff to show. */
/** Line numbers of one hunk, without its lines. */
export interface HunkRange {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

/** GET /file?path= — the file on the PR/MR side, to show unchanged lines around hunks. */
export interface FileContext {
  lines: string[];
  /** Every hunk of the file in the whole PR/MR, so expanding stops at changes shown elsewhere. */
  hunks: HunkRange[];
}

export interface ScopeBody {
  scope: DiffScope;
}

/** Body of POST /verdict. */
export interface VerdictBody {
  /** Indexes of the Claude review's findings you dismissed; the server remembers the last list sent. */
  dismissed?: number[];
}

/** Response of POST /verdict; `verdict` is null for a merged or closed PR/MR. */
export interface VerdictResponse {
  verdict: MergeVerdict | null;
}

/** Body of POST /api/react. */
export interface ReactBody {
  commentId: string;
  content: string;
  remove: boolean;
}

/** Body of POST /api/review. */
export interface SubmitBody {
  comments: ReviewComment[];
  summary: string;
  action: ReviewAction;
}

export type BuildStep = "fetching";

/** Progress reported by GET /api/review while the pipeline is still running. */
export interface BuildingState {
  status: "building";
  step: BuildStep;
}

export interface ReviewErrorState {
  status: "error";
  message: string;
}

export interface ReadyState extends ReviewPayload {
  status: "ready";
}

/** Response shape of GET /api/review. */
export type ReviewApiResponse = BuildingState | ReviewErrorState | ReadyState;

/** Where a queued review is in its pipeline. */
export type QueueStatus = "fetching" | "grouping" | "ready" | "error";

/** One PR/MR of GET /api/queue. */
export interface QueueEntry {
  /** Index into the queue; the review's API lives under `/api/s/<slot>/`. */
  slot: number;
  id: number;
  title: string;
  author: string;
  status: QueueStatus;
  /** URL of the review posted from this session, once submitted. */
  submitted?: string;
  /** Whether it can be merged, once the review is ready; absent for merged or closed ones. */
  verdict?: MergeLevel;
  /** Changed lines to read (`must`) and to skim (`optional`), once grouped. */
  size?: { must: number; optional: number };
}

/** One platform's phone test: the app clicked through on a device, with screenshots. */
export interface PhoneRun {
  platform: Platform;
  status: "idle" | "running" | "done" | "failed";
  /** Bumped per run; screenshot URLs carry it so a rerun doesn't show cached images. */
  run: number;
  /** While running: what's happening now. */
  phase?: string;
  /** Screenshot names so far, served by GET /phone-test/<platform>/shot/<name>. */
  shots: string[];
  result?: PhoneTest;
  /** The commit the finished run tested; differs from the PR head after new commits. */
  headSha?: string;
  error?: string;
}

/**
 * GET /phone-test, POST /phone-test?platform=: one entry per platform the
 * checkout has an app for (or that ran). Empty outside a checkout of the repo.
 */
export interface PhoneTestResponse {
  runs: PhoneRun[];
}
