import type { DiffFile } from "../diff/types.js";
import { claudeArgs, claudeEnvelopeError, extractJsonObject } from "../group/claude.js";
import { findTicket, type Ticket } from "../ticket/jira.js";
import { runCommand, type Runner } from "../util/exec.js";
import { repoArgs } from "./architect.js";
import { PLAIN_WRITING, VERIFY_IN_REPO } from "./writing.js";
import type { PullMeta } from "../host/types.js";

/**
 * - met: implemented by this change
 * - partial: started, something is missing
 * - missing: this change should cover it, but doesn't
 * - later: belongs to another subtask (e.g. the UI of a KMP-only change)
 */
export type AcStatus = "met" | "partial" | "missing" | "later";

export interface AcCriterion {
  /** The criterion's number as the ticket writes it ("AC1", "3", "AK 2.1"), when it has one. */
  id?: string;
  /** The criterion, short, in the ticket's language. */
  text: string;
  status: AcStatus;
  /** Why: what covers it, what's missing, or which subtask takes it over. */
  note: string;
  /** Where in the diff it's implemented, when Claude names a line. */
  path?: string;
  line?: number;
  /** True when path+line exists in the diff, so the UI can jump there. */
  anchored?: boolean;
}

/** Result of POST /ac-check. */
export interface AcCheck {
  ticket: Ticket;
  /** What this change covers, e.g. "KMP only — Android and iOS UI follow in IES-12/IES-13". */
  scope: string;
  /** One line: overall verdict. */
  summary: string;
  criteria: AcCriterion[];
}

const STATUSES = new Set<AcStatus>(["met", "partial", "missing", "later"]);

/**
 * Check the acceptance criteria of the PR/MR's Jira ticket against its diff.
 * Returns null when the PR/MR names no ticket or `acli` can't load it.
 * The ticket is fetched here with `acli`. With `repoRoot` (a local checkout of
 * the reviewed repo), Claude may read the repository to settle what the diff
 * alone can't show, e.g. whether a screen is only reachable for certain roles.
 */
export async function acCheck(
  meta: Pick<PullMeta, "headRef" | "title" | "description">,
  diffText: string,
  files: DiffFile[],
  model?: string,
  repoRoot?: string,
  run: Runner = runCommand,
  previous?: AcCheck,
): Promise<AcCheck | null> {
  const ticket = await findTicket(meta, run);
  if (!ticket) return null;
  const args = repoRoot ? repoArgs(model) : claudeArgs(model);
  const prompt = buildPrompt(ticket, meta.title, diffText, !!repoRoot, previous);
  const { stdout } = await run("claude", args, prompt, { cwd: repoRoot });
  const env = JSON.parse(stdout) as { result?: unknown; is_error?: boolean };
  if (env.is_error || typeof env.result !== "string") {
    throw new Error(claudeEnvelopeError(env as { result?: string }));
  }
  return parseAcCheck(extractJsonObject(env.result), ticket, files);
}

interface RawCheck {
  scope?: unknown;
  summary?: unknown;
  criteria?: unknown;
}

interface RawCriterion {
  id?: unknown;
  text?: unknown;
  status?: unknown;
  note?: unknown;
  path?: unknown;
  line?: unknown;
}

/** Validate Claude's (untrusted) answer; drops malformed criteria, anchors evidence lines. */
export function parseAcCheck(raw: unknown, ticket: Ticket, files: DiffFile[]): AcCheck {
  const r = (raw ?? {}) as RawCheck;
  const anchors = new Set<string>();
  for (const f of files) {
    for (const h of f.hunks) {
      for (const l of h.lines) if (l.newLineNo !== null) anchors.add(`${f.path}\n${l.newLineNo}`);
    }
  }
  const criteria: AcCriterion[] = [];
  for (const item of Array.isArray(r.criteria) ? r.criteria : []) {
    if (!item || typeof item !== "object") continue;
    const c = item as RawCriterion;
    if (typeof c.text !== "string" || !c.text.trim()) continue;
    if (!STATUSES.has(c.status as AcStatus)) continue;
    const id = acId(c.id);
    const criterion: AcCriterion = {
      ...(id ? { id } : {}),
      text: c.text.trim(),
      status: c.status as AcStatus,
      note: typeof c.note === "string" ? c.note.trim() : "",
    };
    if (typeof c.path === "string" && c.path && typeof c.line === "number") {
      criterion.path = c.path;
      criterion.line = c.line;
      criterion.anchored = anchors.has(`${c.path}\n${c.line}`);
    }
    criteria.push(criterion);
  }
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    ticket,
    scope: text(r.scope),
    summary: text(r.summary) || (criteria.length ? tally(criteria) : "No acceptance criteria found in the ticket."),
    criteria,
  };
}

/** A short AC label ("AC1", "3", "AK 2.1"); anything long is a sentence, not a number. */
function acId(v: unknown): string | undefined {
  const id = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  return id && id.length <= 12 ? id : undefined;
}

function tally(criteria: AcCriterion[]): string {
  const n = (s: AcStatus) => criteria.filter((c) => c.status === s).length;
  return (["met", "partial", "missing", "later"] as const)
    .filter((s) => n(s) > 0)
    .map((s) => `${n(s)} ${s}`)
    .join(", ");
}

function issueBlock(label: string, i: { key: string; type: string; summary: string; status: string; description: string }): string {
  return `${label}: ${i.key} (${i.type}, ${i.status}) — ${i.summary}
Description:
${i.description || "(empty)"}`;
}

const REPO_STEP = `
You can read the repository (Read, Grep, Glob; the working directory is the repo root). The diff is the truth for the changed code; the checkout may be on another branch.
Before you mark an AC "partial" or "missing" because something isn't in the diff, look for it in the repo. Typical cases:
- Access or role rules: find where the screen, sheet or action is opened and which state or role gates that path. A restriction that comes from navigation (only reachable from a screen that only certain roles see) counts as covered. Say so in the note and name the file that gates it.
- Logic, texts or validation the AC needs that may already exist in shared code, a ViewModel, use case or resource file.
${VERIFY_IN_REPO}
`;

/** The check from before the latest commits, so this run builds on it. */
function previousStep(previous: AcCheck): string {
  const list = previous.criteria
    .map((c) => `- ${c.id ? `${c.id} ` : ""}[${c.status}] ${c.text} — ${c.note}`)
    .join("\n");
  return `
An earlier check of this PR, before its latest commits, came to this. Keep its criteria, ids and wording; change a status or note only where the diff now shows something else:
Scope: ${previous.scope}
${list || "- (no criteria found)"}
`;
}

function buildPrompt(ticket: Ticket, prTitle: string, diffText: string, withRepo = false, previous?: AcCheck): string {
  const parent = ticket.parent
    ? `\n\n${issueBlock("Parent story", ticket.parent)}

Subtasks of the parent (how the work is split):
${ticket.parent.subtasks.map((s) => `- ${s.key}${s.key === ticket.key ? " (this PR)" : ""}: ${s.summary} [${s.status}]`).join("\n")}`
    : "";

  return `You check whether a pull request fulfils the acceptance criteria (AC) of its Jira ticket.

${issueBlock("Ticket of this PR", ticket)}${parent}

PR title: ${prTitle}

Steps:
1. Collect the acceptance criteria. They are usually in the ticket's description, or in the parent story when the ticket is a subtask (sections like "Acceptance criteria", "Akzeptanzkriterien", "AC", "Given/When/Then"). Keep nested points with their criterion. Ignore preconditions, documentation links and definition-of-done boilerplate.
2. Work out the scope of this PR from the ticket summary (prefixes like "KMP:", "Shared:", "Backend:", "Android:", "iOS:", "Web:"), the sibling subtasks and the changed file paths.
   - Shared logic only (KMP / shared module / backend), with the UI in other subtasks: an AC is "met" when the logic it needs is there. Parts that only the UI can deliver (screens, dialogs, texts shown, navigation) are "later" — name the subtask that takes them over. Never "missing" just because the UI isn't there.
   - A platform task (Android, iOS, web) or a ticket without such a split: every AC must be covered by this PR, or by shared code that already exists (it may not be in the diff). Mark gaps "missing" or "partial".
3. Check every AC against the diff. Be concrete: name the function, screen or string that covers it. Exact texts from the ticket (messages, labels) must match — a different wording is "partial".
${withRepo ? REPO_STEP : `
You only see the diff. When an AC depends on code outside it (who can reach a screen, existing shared logic), say what the diff doesn't show in one sentence. Don't hand the reader a to-do like "check whether …".
`}
Status: "met" | "partial" | "missing" | "later".

"id": the criterion's number or label exactly as the ticket writes it ("AC1", "3", "AK 2.1"), also when it's a table's # column. Nested points that are part of a criterion take its number, or their own sub-number when the ticket gives one. Leave "id" out when the ticket doesn't number its criteria; never invent a numbering.

Write in the ticket's language. "text": the criterion in a few words, in the ticket's own terms. "note": one short sentence, two at most: what covers it, or what's missing and what that means for the user. Add "path" and "line" (new-file line number from the diff) when one place in the diff shows it best.

${PLAIN_WRITING}

Output JSON only:
{ "scope": "<one line: what this PR covers and what follows elsewhere>", "summary": "<one line verdict, e.g. '3 of 4 met, dialog text differs'>", "criteria": [{ "id": "...", "text": "...", "status": "...", "note": "...", "path": "...", "line": 0 }] }
If the ticket has no acceptance criteria, return an empty "criteria" array and say so in "summary".
${previous ? previousStep(previous) : ""}
Unified diff:
${diffText}`;
}
