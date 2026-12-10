// Mirror of the server payload (src/server/payload.ts). Keep in sync.

export type LineType = "context" | "add" | "del";
export type Importance = "high" | "medium" | "low";
export type FileStatus = "added" | "deleted" | "modified" | "renamed";

export interface DiffLine {
  type: LineType;
  content: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface Hunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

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

export interface DiffFile {
  path: string;
  oldPath: string;
  status: FileStatus;
  binary: boolean;
  hunks: Hunk[];
}

export interface Group {
  title: string;
  importance: Importance;
  summary: string;
  /** Why the group is only worth a skim ("Lockfile", "Rename only"); it doesn't count towards progress. */
  optional?: string;
  /** One or two concrete things to check. */
  checks?: string[];
  hunks: string[];
}

export interface Grouping {
  groups: Group[];
  ungrouped: string[];
}

export type PullState = "open" | "draft" | "merged" | "closed";

export interface PullMeta {
  host: "github" | "gitlab" | "local";
  id: number;
  title: string;
  author: string;
  url: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  state: PullState;
  /** PR/MR description as markdown; "" when there is none. */
  description: string;
  /** CI and conflicts as the host reports them; absent for local reviews or when it couldn't be read. */
  merge?: MergeSignals;
}

/** What the host itself says about merging the PR/MR. */
export interface MergeSignals {
  ci: "passing" | "failing" | "pending" | "none";
  failedChecks: string[];
  conflicts: "none" | "conflicting" | "unknown";
}

/**
 * - ready: nothing stands in the way of merging
 * - notes: mergeable, with remarks worth a look
 * - blocked: at least one reason not to merge yet
 * - pending: nothing blocks so far, but a check is still running
 */
export type MergeLevel = "ready" | "notes" | "blocked" | "pending";

export type MergeReasonKind =
  | "finding"
  | "criterion"
  | "threads"
  | "ci"
  | "conflicts"
  | "draft"
  | "no-review";

export interface MergeReason {
  kind: MergeReasonKind;
  blocking: boolean;
  /** One short line, shown as is. */
  text: string;
  /** Where to jump, for findings and criteria anchored in the diff. */
  path?: string;
  line?: number;
}

/** The answer to "can this be merged?", derived from the checks without another Claude call. */
export interface MergeVerdict {
  level: MergeLevel;
  /** Blocking reasons first. */
  reasons: MergeReason[];
  /** Checks still running ("Claude review", "Ticket check"); more reasons may follow. */
  waiting: string[];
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

export type DiffScope = "full" | "since-last-review";

export interface LastReview {
  /** Commit the review was submitted on. */
  sha: string;
  submittedAt: string;
}

export interface ReviewPayload {
  meta: PullMeta;
  files: DiffFile[];
  grouping: Grouping;
  existingComments: ExistingComment[];
  diffScope: DiffScope;
  /** Your latest submitted review of this PR/MR, if any. */
  lastReview?: LastReview;
  reactionsSupported: boolean;
  architectStarted?: boolean;
  /** True when the Jira ticket check runs alongside grouping. */
  acCheckStarted?: boolean;
  /** True while `grouping` is only a fallback and Claude's real grouping is still running. */
  groupingPending?: boolean;
  /** Bumped on every refresh; 0 for the original review. */
  rev: number;
  refresh?: RefreshSummary;
}

export type RefreshSource = "local" | "remote";

export interface RefreshSummary {
  /** "memory": the review picked up from an earlier run on startup. */
  source: RefreshSource | "memory";
  /** Local commits not yet pushed — inline comments can't be posted while > 0. */
  ahead: number;
  hunksUnchanged: number;
  hunksChanged: number;
  hunksNew: number;
  findingsStale: number;
  existingDetached: number;
}

/** path → old new-side line → refreshed new-side line. */
export type LineMap = Record<string, Record<number, number>>;

export interface RefreshResponse {
  payload: ReviewPayload;
  lineMap: LineMap;
  summary: RefreshSummary;
}

export type BuildStep = "fetching";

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

/** GET/PUT /state: drafts and viewed hunks, kept on disk between runs. */
export interface SavedReview {
  comments: ReviewComment[];
  /** Content hashes of viewed hunks (see `hunkHash`). */
  viewed: string[];
  summary: string;
  /** Claude review findings (indexes) turned into a draft, and dismissed. */
  adoptedFindings: number[];
  dismissedFindings: number[];
}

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

export type ReviewApiResponse = BuildingState | ReviewErrorState | ReadyState;

export interface ReviewComment {
  path: string;
  line: number;
  body: string;
}

export type ReviewAction = "comment" | "approve" | "request_changes";

export interface Reaction {
  content: string;
  count: number;
  viewerReacted: boolean;
}

export interface ExistingComment {
  id: string;
  path: string;
  line: number;
  author: string;
  body: string;
  resolved: boolean;
  reactions: Reaction[];
}

/** A resolved hunk with its owning file path, keyed by "path:Hn". */
export interface ResolvedHunk {
  ref: string;
  path: string;
  hunk: Hunk;
}

export type ArchitectSeverity = "important" | "design" | "convention" | "nit" | "pre-existing";

export interface ArchitectFinding {
  path: string;
  /** New-file line number */
  line: number;
  severity: ArchitectSeverity;
  comment: string;
  /** Whether path+line was validated against the parsed diff server-side */
  anchored: boolean;
  /** Set on refresh when the line this pointed at is gone — usually because it's fixed. */
  stale?: boolean;
}

export interface ArchitectReview {
  verdict: "clean" | "issues";
  summary: string;
  findings: ArchitectFinding[];
  /** Claude's read on the project's stage; decides whether backward compatibility matters. */
  stage?: string;
}

export interface JiraIssue {
  key: string;
  type: string;
  summary: string;
  status: string;
  description: string;
}

export interface Ticket extends JiraIssue {
  url?: string;
  parent?: JiraIssue & {
    url?: string;
    subtasks: { key: string; summary: string; status: string }[];
  };
}

/** met / partial / missing, or "later" when another subtask (e.g. the UI) takes it over. */
export type AcStatus = "met" | "partial" | "missing" | "later";

export interface AcCriterion {
  /** The criterion's number as the ticket writes it ("AC1", "3"), when it has one. */
  id?: string;
  text: string;
  status: AcStatus;
  note: string;
  path?: string;
  line?: number;
  anchored?: boolean;
}

/** The PR/MR's Jira acceptance criteria, checked against the diff. */
export interface AcCheck {
  ticket: Ticket;
  scope: string;
  summary: string;
  criteria: AcCriterion[];
}

/** ok: works as described · issue: reachable, but wrong · blocked: couldn't get there. */
export type PhoneStepStatus = "ok" | "issue" | "blocked";

export interface PhoneStep {
  title: string;
  status: PhoneStepStatus;
  note: string;
  /** Screenshot name, served by GET /phone-test/shot/<name>. */
  shot?: string;
  ac?: string;
}

export interface PhoneTest {
  device: string;
  summary: string;
  steps: PhoneStep[];
}

export type Platform = "android" | "ios";

/** One platform's phone test. */
export interface PhoneRun {
  platform: Platform;
  status: "idle" | "running" | "done" | "failed";
  run: number;
  phase?: string;
  shots: string[];
  result?: PhoneTest;
  /** The commit the finished run tested. */
  headSha?: string;
  error?: string;
}

/** GET /phone-test, POST /phone-test?platform=: one entry per platform the checkout has an app for. */
export interface PhoneTestResponse {
  runs: PhoneRun[];
}
