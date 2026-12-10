import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { PullMeta, ReviewComment } from "../host/types.js";

/**
 * What you did in a review so far, kept on disk so a reload, a crash or the
 * next `reviewer` run picks up where you left off.
 */
export interface SavedReview {
  /** Drafted inline comments, not submitted yet. */
  comments: ReviewComment[];
  /** Content hashes of the hunks you marked viewed; a hunk that changes gets a new hash. */
  viewed: string[];
  /** Draft of the overall review summary. */
  summary: string;
  /** Claude review findings (indexes) you turned into a draft. */
  adoptedFindings: number[];
  /** Claude review findings (indexes) you dismissed. */
  dismissedFindings: number[];
}

export const EMPTY_REVIEW: SavedReview = {
  comments: [],
  viewed: [],
  summary: "",
  adoptedFindings: [],
  dismissedFindings: [],
};

/** `$XDG_STATE_HOME/reviewer/reviews`, `~/.local/state/reviewer/reviews` by default. */
export function defaultStateDir(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "reviewer", "reviews");
}

/** One file per PR/MR (or local branch), named by a hash of what identifies it. */
export function reviewKey(meta: PullMeta, cwd = process.cwd()): string {
  const id = meta.url || `local:${cwd}:${meta.headRef}`;
  return createHash("sha1").update(id).digest("hex").slice(0, 16);
}

export function parseSaved(raw: unknown): SavedReview {
  const o = (raw ?? {}) as Partial<Record<keyof SavedReview, unknown>>;
  const comments = Array.isArray(o.comments)
    ? o.comments.filter(
        (c): c is ReviewComment =>
          !!c &&
          typeof (c as ReviewComment).path === "string" &&
          Number.isInteger((c as ReviewComment).line) &&
          typeof (c as ReviewComment).body === "string",
      )
    : [];
  const viewed = Array.isArray(o.viewed) ? o.viewed.filter((v): v is string => typeof v === "string") : [];
  const indexes = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n >= 0) : []);
  return {
    comments,
    viewed,
    summary: typeof o.summary === "string" ? o.summary : "",
    adoptedFindings: indexes(o.adoptedFindings),
    dismissedFindings: indexes(o.dismissedFindings),
  };
}

export async function loadReview(dir: string, key: string): Promise<SavedReview> {
  try {
    return parseSaved(JSON.parse(await readFile(join(dir, `${key}.json`), "utf8")));
  } catch {
    return parseSaved({});
  }
}

export function saveReview(dir: string, key: string, review: SavedReview): Promise<void> {
  return writeJsonAtomic(join(dir, `${key}.json`), review);
}

/** Write via a temp file and rename, so a crash mid-write never leaves half a file. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, file);
}
