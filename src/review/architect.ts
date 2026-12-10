import type { DiffFile } from "../diff/types.js";
import { claudeArgs, claudeEnvelopeError, extractJsonObject } from "../group/claude.js";
import { runCommand, type Runner } from "../util/exec.js";
import { PLAIN_WRITING, VERIFY_IN_REPO } from "./writing.js";

export type ArchitectSeverity = "important" | "design" | "convention" | "nit" | "pre-existing";

export interface ArchitectFinding {
  path: string;
  /** New-file line number */
  line: number;
  severity: ArchitectSeverity;
  /** One or two short sentences: what goes wrong, and the fix. */
  comment: string;
  /** Set server-side once validated against the parsed diff */
  anchored: boolean;
  /** Set on refresh when the line this pointed at is gone — usually because you fixed it. */
  stale?: boolean;
}

export interface ArchitectReview {
  verdict: "clean" | "issues";
  summary: string;
  findings: ArchitectFinding[];
  /**
   * Claude's read on the project's stage, e.g. "In development — version 0.3.0,
   * no release tags". Decides whether backward compatibility matters.
   */
  stage?: string;
}

const SEVERITIES = new Set<ArchitectSeverity>(["important", "design", "convention", "nit", "pre-existing"]);

/** Read-only tools the architect gets when it can look at the repository. */
const REPO_TOOLS = "Read,Grep,Glob";

interface ClaudeEnvelope {
  result?: string;
  is_error?: boolean;
}

/**
 * Run an independent architect review of the diff via the local `claude` CLI,
 * then validate every finding against the parsed diff so the UI knows which
 * ones can be anchored inline.
 *
 * With `repoRoot` (a local checkout of the reviewed repo), Claude may read the
 * repository to compare the change with how the project already does things.
 */
export async function architectReview(
  diffText: string,
  files: DiffFile[],
  model?: string,
  repoRoot?: string,
  run: Runner = runCommand,
  reported?: ArchitectFinding[],
): Promise<ArchitectReview> {
  const args = repoRoot ? repoArgs(model) : claudeArgs(model);
  const tags = repoRoot ? await releaseTags(repoRoot, run) : undefined;
  const { stdout } = await run("claude", args, buildPrompt(diffText, !!repoRoot, tags, reported), { cwd: repoRoot });
  const env = JSON.parse(stdout) as ClaudeEnvelope;
  if (env.is_error || typeof env.result !== "string") {
    throw new Error(claudeEnvelopeError(env));
  }
  const raw = extractJsonObject(env.result);
  return parseReview(raw, files);
}

/**
 * The checkout's tags, newest first — a hint whether anything was ever
 * released. The file tools can't run git, so this goes into the prompt.
 */
async function releaseTags(repoRoot: string, run: Runner): Promise<string[] | undefined> {
  try {
    const { stdout } = await run("git", ["-C", repoRoot, "tag", "--sort=-creatordate"]);
    return stdout.split("\n").map((t) => t.trim()).filter(Boolean);
  } catch {
    return undefined;
  }
}

interface RawFinding {
  path?: unknown;
  line?: unknown;
  severity?: unknown;
  comment?: unknown;
  fix?: unknown;
}

interface RawReview {
  stage?: unknown;
  verdict?: unknown;
  summary?: unknown;
  findings?: unknown;
}

/** Build the set of valid new-side "path\nline" anchors present in the parsed diff. */
function anchorSet(files: DiffFile[]): Set<string> {
  const set = new Set<string>();
  for (const f of files) {
    for (const h of f.hunks) {
      for (const l of h.lines) {
        if (l.newLineNo !== null) set.add(`${f.path}\n${l.newLineNo}`);
      }
    }
  }
  return set;
}

/**
 * Validate raw (untrusted, LLM-produced) findings against the parsed diff.
 * Malformed entries are dropped; well-formed ones are kept and tagged
 * `anchored: true/false` depending on whether path+line actually exists in
 * the diff — never dropped just for being unanchored.
 */
export function validateFindings(raw: unknown, files: DiffFile[]): ArchitectFinding[] {
  if (!Array.isArray(raw)) return [];
  const anchors = anchorSet(files);
  const out: ArchitectFinding[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const f = item as RawFinding;
    if (typeof f.path !== "string" || !f.path) continue;
    if (typeof f.line !== "number" || !Number.isFinite(f.line)) continue;
    if (typeof f.comment !== "string" || !f.comment.trim()) continue;
    const severity = SEVERITIES.has(f.severity as ArchitectSeverity)
      ? (f.severity as ArchitectSeverity)
      : "nit";
    // Older answers kept the fix apart; it now belongs at the end of the comment.
    const fix = typeof f.fix === "string" && f.fix.trim() ? ` ${f.fix.trim()}` : "";
    out.push({
      path: f.path,
      line: f.line,
      severity,
      comment: f.comment.trim() + fix,
      anchored: anchors.has(`${f.path}\n${f.line}`),
    });
  }
  return out;
}

function parseReview(raw: unknown, files: DiffFile[]): ArchitectReview {
  const r = (raw ?? {}) as RawReview;
  const findings = validateFindings(r.findings, files);
  const verdict: ArchitectReview["verdict"] =
    r.verdict === "issues" || findings.length > 0 ? "issues" : "clean";
  const summary =
    typeof r.summary === "string" && r.summary.trim()
      ? r.summary.trim()
      : findings.length === 0
        ? "No blocking issues found."
        : `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
  const stage = typeof r.stage === "string" && r.stage.trim() ? r.stage.trim() : undefined;
  return { verdict, summary, findings, ...(stage ? { stage } : {}) };
}

/** claudeArgs, plus read-only file tools. Still no MCP servers, settings or hooks. */
export function repoArgs(model?: string): string[] {
  const args = claudeArgs(model);
  args[args.indexOf("--tools") + 1] = REPO_TOOLS;
  return [...args, "--allowedTools", REPO_TOOLS];
}

const REPO_STEP = `
You can read the repository (Read, Grep, Glob; the working directory is the repo root). Use it to learn how this project does things, then check the change follows it:
- First read the project's own rules if present: CLAUDE.md, AGENTS.md, CONTRIBUTING*, docs on architecture, lint configs (detekt, ktlint, SwiftLint, ESLint).
- For each new class, screen, endpoint or pattern in the diff, open one to three comparable existing files (same layer, a sibling feature) and compare: layering and where code lives, naming of building blocks (ViewModel, UseCase, Repository, …), dependency injection, state and error handling, existing helpers, base classes or UI components that should have been reused, how tests are written.
- Report deviations with severity "convention" and name the existing file that shows the project's way. Only clear, consistent conventions count — not one-off differences or your own taste.
- The checked-out branch may differ from the PR: the diff is the truth for the changed code, the repo shows the conventions. Keep the exploration focused; don't read the whole codebase.
- ${VERIFY_IN_REPO}
`;

function tagLine(tags: string[]): string {
  if (tags.length === 0) return "Git tags in this checkout: none.";
  const shown = tags.slice(0, 5).join(", ");
  return `Git tags in this checkout (${tags.length}, newest first): ${shown}${tags.length > 5 ? ", …" : ""}.`;
}

function stageStep(withRepo: boolean, tags?: string[]): string {
  const clues = withRepo
    ? `Clues: app or package version (0.x, versionName, CFBundleShortVersionString, package.json), release tags, CHANGELOG or release notes, store metadata (e.g. fastlane), database migrations kept for old versions, the README.${tags ? `\n${tagLine(tags)}` : ""}`
    : "Clues: version numbers, migrations or release notes in the diff. Without any, the stage is unknown.";
  return `
Project stage — decide this first: is the product still in development (no real users or data out there yet) or released (people use it, data from older versions exists)?
${clues}
Backward compatibility depends on it: migrating stored or cached data, old app versions talking to a changed API, renamed persisted fields, changed defaults for existing installs.
- In development: don't report these. Breaking old data or old builds is fine.
- Released: report them; usually "important" when users lose data or see wrong state.
- Unknown: at most "nit", and say it only matters once the product is released.
Bugs that also hit a fresh install are real bugs in every stage.
`;
}

/**
 * For a follow-up run: the diff holds only what's new since the last review,
 * and what that review already said shouldn't come back.
 */
function followUpStep(reported: ArchitectFinding[]): string {
  const list = reported.length
    ? reported.map((f) => `- ${f.path}:${f.line} (${f.severity}) ${f.comment}`).join("\n")
    : "- none";
  return `
This pull request was reviewed before. The diff below holds only the hunks that are new or changed since then; everything else was reviewed already and is unchanged. Hunk headers keep the real line numbers.
Findings already reported — don't repeat them, also not in other words:
${list}
`;
}

function buildPrompt(diffText: string, withRepo = false, tags?: string[], reported?: ArchitectFinding[]): string {
  return `You are an independent senior software architect reviewing a pull-request diff. Your job: find real problems, not to look thorough.
${withRepo ? REPO_STEP : ""}${stageStep(withRepo, tags)}
Process:
1. Read the entire diff.
2. List candidate findings.
3. For each candidate, try to refute it: check that the diff lines actually support the claim. Drop any finding you cannot back with specific lines from this diff, and any finding you are less than ~80% confident is a real problem.
4. Output only the survivors as JSON.

Never report:
- style, formatting, or naming preferences${withRepo ? " (a clear project convention is not a preference — see \"convention\")" : ""}
- restating or explaining what the code does
- issues in unchanged context lines, unless it is a real bug — then tag it "pre-existing"
- speculative suggestions ("consider adding tests/logging/docs")
- hypothetical edge cases without a concrete failure path

Severity:
- "important": would block merge — bugs, data loss, security, broken behavior
- "design": wrong abstraction, awkward API shape, inconsistency with the rest of the change
${withRepo ? `- "convention": works, but doesn't follow how this project does things; name the file that shows the project's way
` : ""}- "nit": small worthwhile improvement (at most 5 nits total)
- "pre-existing": real bug visible in context lines but not introduced by this change; never blocking

${PLAIN_WRITING}
- Each finding is one "comment" of one or two short sentences: what goes wrong, then the fix. No separate fix. Write in English.

Output JSON only:
{ "stage": "<In development | Released | Stage unknown> — <main clue, a few words>", "verdict": "clean" | "issues", "summary": "<one line: tally like '1 important, 2 nits' or 'No blocking issues found.'>", "findings": [{ "path": "...", "line": <new-file line number>, "severity": "...", "comment": "..." }] }
If nothing survives, return verdict "clean" with an empty findings array.
${reported ? followUpStep(reported) : ""}
Unified diff:
${diffText}`;
}
