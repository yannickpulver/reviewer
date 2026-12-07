import type { ExistingComment, PullMeta } from "../host/types.js";
import type { AcCheck } from "./acCheck.js";
import type { ArchitectFinding, ArchitectReview } from "./architect.js";

/**
 * - ready: nothing stands in the way of merging
 * - notes: mergeable, with remarks worth a look
 * - blocked: at least one reason not to merge yet
 * - pending: nothing blocks so far, but a check is still running
 */
export type MergeLevel = "ready" | "notes" | "blocked" | "pending";

export type MergeReasonKind =
  /** A finding of the Claude review. */
  | "finding"
  /** An acceptance criterion of the Jira ticket. */
  | "criterion"
  /** Review threads nobody resolved yet. */
  | "threads"
  | "ci"
  | "conflicts"
  | "draft"
  /** A check didn't run or failed, so the verdict only covers the rest. */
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

/** Where a background check stands. "off": never started (e.g. --no-architect, no ticket). */
export type CheckState<T> =
  | { status: "off" }
  | { status: "running" }
  | { status: "failed" }
  | { status: "done"; result: T };

export interface MergeVerdictInput {
  meta: Pick<PullMeta, "host" | "state" | "merge">;
  existingComments: ExistingComment[];
  architect: CheckState<ArchitectReview>;
  /** `result: null` when the PR/MR names no ticket. */
  acCheck: CheckState<AcCheck | null>;
  /** Indexes into `architect.result.findings` the reviewer dismissed in the UI. */
  dismissed?: number[];
}

/**
 * Decide whether the PR/MR can be merged. Returns null for a merged or closed
 * PR/MR, where the question no longer comes up.
 */
export function mergeVerdict(input: MergeVerdictInput): MergeVerdict | null {
  const { meta, architect, acCheck } = input;
  if (meta.state === "merged" || meta.state === "closed") return null;
  const merge = meta.merge;
  const findings = openFindings(input);

  const blocking: MergeReason[] = [];
  if (meta.state === "draft") blocking.push(block("draft", "Still a draft"));
  if (merge?.conflicts === "conflicting") blocking.push(block("conflicts", "Conflicts with the base branch"));
  if (merge?.ci === "failing") blocking.push(block("ci", ciFailingText(merge.failedChecks)));
  for (const f of findings.filter((f) => f.severity === "important")) {
    blocking.push({ ...block("finding", shortLine(f.comment)), ...at(f) });
  }
  if (acCheck.status === "done" && acCheck.result) {
    for (const c of acCheck.result.criteria) {
      if (c.status !== "missing" && c.status !== "partial") continue;
      blocking.push({ ...block("criterion", `${criterionLabel(c.id)} ${c.status}: ${shortLine(c.text)}`), ...at(c) });
    }
  }
  const threads = openThreads(input.existingComments);
  if (threads > 0) {
    blocking.push(block("threads", `${threads} open review ${threads === 1 ? "thread" : "threads"}`));
  }

  const notes: MergeReason[] = [];
  for (const f of findings.filter((f) => f.severity === "design" || f.severity === "convention")) {
    notes.push({ ...note("finding", shortLine(f.comment)), ...at(f) });
  }
  if (merge?.ci === "pending") notes.push(note("ci", "CI is still running"));
  // A local branch has neither; on a host, missing signals mean "ready" would promise too much.
  if (!merge && meta.host !== "local") notes.push(note("ci", "CI and conflicts unknown: the host didn't report them"));
  if (architect.status === "off" || architect.status === "failed") {
    const why = architect.status === "off" ? "didn't run" : "failed";
    notes.push(note("no-review", `Claude review ${why}: this covers only CI, threads and the ticket`));
  }
  if (acCheck.status === "failed") {
    notes.push(note("no-review", "Ticket check failed: the acceptance criteria aren't covered"));
  }

  const waiting: string[] = [];
  if (architect.status === "running") waiting.push("Claude review");
  if (acCheck.status === "running") waiting.push("Ticket check");

  const reasons = [...blocking, ...notes];
  const level: MergeLevel = blocking.length
    ? "blocked"
    : waiting.length
      ? "pending"
      : reasons.length
        ? "notes"
        : "ready";
  return { level, reasons, waiting };
}

/** Findings of the finished Claude review that still apply: not fixed since (stale), not dismissed. */
function openFindings({ architect, dismissed = [] }: MergeVerdictInput): ArchitectFinding[] {
  if (architect.status !== "done") return [];
  const gone = new Set(dismissed);
  return architect.result.findings.filter((f, i) => !f.stale && !gone.has(i));
}

/** Unresolved existing comments grouped by line, as a stand-in for threads (comments carry no thread id). */
function openThreads(comments: ExistingComment[]): number {
  return new Set(comments.filter((c) => !c.resolved).map((c) => `${c.path}\n${c.line}`)).size;
}

function ciFailingText(failed: string[]): string {
  if (failed.length === 0) return "CI is failing";
  const more = failed.length > 3 ? ` and ${failed.length - 3} more` : "";
  return `CI is failing: ${failed.slice(0, 3).join(", ")}${more}`;
}

/** "AC3", or the ticket's own label like "AK 2.1"; plain numbers get the AC prefix. */
function criterionLabel(id: string | undefined): string {
  if (!id) return "Criterion";
  return /^\d/.test(id) ? `AC${id}` : id;
}

const MAX_LINE = 140;

/** First sentence on one line, cut to fit a reason row. */
function shortLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentence = flat.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? flat;
  return sentence.length > MAX_LINE ? `${sentence.slice(0, MAX_LINE - 1).trimEnd()}…` : sentence;
}

/** Jump target, only when the line exists in the diff. */
function at(x: { path?: string; line?: number; anchored?: boolean }): Pick<MergeReason, "path" | "line"> {
  return x.anchored && x.path && x.line ? { path: x.path, line: x.line } : {};
}

function block(kind: MergeReasonKind, text: string): MergeReason {
  return { kind, blocking: true, text };
}

function note(kind: MergeReasonKind, text: string): MergeReason {
  return { kind, blocking: false, text };
}
