import type { PullMeta } from "../host/types.js";
import { runCommand, type Runner } from "../util/exec.js";

/** A Jira ticket as plain text, ready to hand to Claude. */
export interface JiraIssue {
  key: string;
  type: string;
  summary: string;
  status: string;
  /** Description as plain text; "" when there is none. */
  description: string;
}

/** The ticket a PR/MR implements, plus its parent story when it is a subtask. */
export interface Ticket extends JiraIssue {
  /** Browse link, when the Jira site is known. */
  url?: string;
  parent?: JiraIssue & {
    url?: string;
    /** All subtasks of the parent, this one included: shows how the work is split (KMP / Android / iOS…). */
    subtasks: { key: string; summary: string; status: string }[];
  };
}

/** Jira keys like IES-1234. The project part needs two characters, so "A-1" never matches. */
const KEY = /\b([A-Za-z][A-Za-z0-9]+-\d+)\b/g;

/**
 * Ticket keys a PR/MR may refer to, most likely first: branch name, then
 * title, then description. Deduplicated, upper-cased, at most `max`.
 */
export function ticketKeyCandidates(
  meta: Pick<PullMeta, "headRef" | "title" | "description">,
  max = 3,
): string[] {
  const out: string[] = [];
  // Only the branch name is matched case-insensitively (feature/ies-1234-foo);
  // lower-case words in prose ("utf-8") aren't tickets.
  const sources: [string, boolean][] = [
    [meta.headRef, true],
    [meta.title, false],
    [meta.description, false],
  ];
  for (const [text, anyCase] of sources) {
    for (const m of text.matchAll(KEY)) {
      const key = m[1]!;
      if (!anyCase && key !== key.toUpperCase()) continue;
      const upper = key.toUpperCase();
      if (!out.includes(upper)) out.push(upper);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * Find and load the Jira ticket a PR/MR refers to via `acli` (the Atlassian
 * CLI, already logged in). Returns null when no key matches a ticket, or when
 * `acli` is missing or not logged in — the ticket check is optional.
 */
export async function findTicket(
  meta: Pick<PullMeta, "headRef" | "title" | "description">,
  run: Runner = runCommand,
): Promise<Ticket | null> {
  const keys = ticketKeyCandidates(meta);
  if (keys.length === 0) return null;
  const site = await jiraSite(run);
  if (site === undefined) return null;
  const browse = (key: string) => (site ? `https://${site}/browse/${key}` : undefined);

  for (const key of keys) {
    const raw = await viewIssue(key, "summary,description,issuetype,status,parent", run);
    if (!raw) continue;
    const issue = toIssue(raw);
    const ticket: Ticket = { ...issue, url: browse(issue.key) };
    const parentKey = str(obj(raw.fields?.parent)?.key);
    if (parentKey) {
      const p = await viewIssue(parentKey, "summary,description,issuetype,status,subtasks", run);
      if (p) {
        const subtasks = arr(p.fields?.subtasks).map((s) => ({
          key: str(obj(s)?.key),
          summary: str(obj(obj(s)?.fields)?.summary),
          status: str(obj(obj(obj(s)?.fields)?.status)?.name),
        }));
        ticket.parent = { ...toIssue(p), url: browse(parentKey), subtasks };
      }
    }
    return ticket;
  }
  return null;
}

/** The logged-in Jira site ("acme.atlassian.net"), "" if unknown, undefined when acli is unusable. */
async function jiraSite(run: Runner): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await run("acli", ["jira", "auth", "status"]);
    const text = stdout + stderr;
    if (!/authenticated/i.test(text) || /not authenticated|unauthenticated/i.test(text)) {
      return undefined;
    }
    return /Site:\s*(\S+)/.exec(text)?.[1] ?? "";
  } catch {
    return undefined;
  }
}

interface RawIssue {
  key?: unknown;
  fields?: Record<string, unknown>;
}

async function viewIssue(key: string, fields: string, run: Runner): Promise<RawIssue | null> {
  try {
    const { stdout } = await run("acli", ["jira", "workitem", "view", key, "--json", "--fields", fields]);
    const raw = JSON.parse(stdout) as RawIssue;
    return raw && typeof raw === "object" && raw.fields ? raw : null;
  } catch {
    return null; // not a ticket (e.g. "ISO-8601" in a description) or no access
  }
}

function toIssue(raw: RawIssue): JiraIssue {
  const f = raw.fields ?? {};
  return {
    key: str(raw.key),
    type: str(obj(f.issuetype)?.name),
    summary: str(f.summary).trim(),
    status: str(obj(f.status)?.name),
    description: adfToText(f.description).trim(),
  };
}

const BLOCKS = new Set(["paragraph", "heading", "codeBlock", "blockquote", "rule", "mediaSingle", "table"]);

/**
 * Atlassian Document Format → plain text: paragraphs on their own lines,
 * list items as "- ", links and mentions kept as text. Plain strings (Jira
 * Server / API v2) pass through unchanged.
 */
export function adfToText(node: unknown, depth = 0): string {
  if (typeof node === "string") return node;
  const n = obj(node);
  if (!n) return "";
  const kids = arr(n.content);
  const attrs = obj(n.attrs);
  switch (n.type) {
    case "text":
      return str(n.text);
    case "hardBreak":
      return "\n";
    case "mention":
    case "emoji":
      return str(attrs?.text);
    case "inlineCard":
    case "blockCard":
      return str(attrs?.url);
    case "listItem": {
      const body = kids.map((k) => adfToText(k, depth + 1)).join("").trim();
      return `${"  ".repeat(depth)}- ${body}\n`;
    }
    case "bulletList":
    case "orderedList":
      return kids.map((k) => adfToText(k, depth)).join("");
    case "tableRow":
      return kids.map((k) => adfToText(k, depth).trim()).join(" | ") + "\n";
  }
  const text = kids.map((k) => adfToText(k, depth)).join("");
  return BLOCKS.has(str(n.type)) ? `${text}\n` : text;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
