import type { DiffFile, Group, Hunk, ResolvedHunk, ReviewComment } from "@/types";
import { lineKey } from "./diff";

/**
 * Identity of a hunk's content: path plus its lines, without line numbers. A
 * hunk that only moved keeps its hash, one whose code changed gets a new one,
 * so "viewed" survives a refresh or a new push exactly where nothing changed.
 */
export function hunkHash(path: string, hunk: Hunk): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  feed(path);
  for (const l of hunk.lines) feed(`\n${l.type[0]}${l.content}`);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** One file of a group, as the group view shows it. */
export interface GroupFile {
  path: string;
  hunks: Hunk[];
  hashes: string[];
  added: number;
  removed: number;
}

/** A group's hunks, per file in diff order. */
export function groupFiles(group: Group, index: Map<string, ResolvedHunk>): GroupFile[] {
  const files: GroupFile[] = [];
  for (const ref of group.hunks) {
    const r = index.get(ref);
    if (!r) continue;
    let f = files.find((x) => x.path === r.path);
    if (!f) {
      f = { path: r.path, hunks: [], hashes: [], added: 0, removed: 0 };
      files.push(f);
    }
    f.hunks.push(r.hunk);
    f.hashes.push(hunkHash(r.path, r.hunk));
    for (const l of r.hunk.lines) {
      if (l.type === "add") f.added++;
      else if (l.type === "del") f.removed++;
    }
  }
  return files;
}

/** True once every hash is viewed; an empty list counts as not viewed. */
export function allViewed(hashes: string[], viewed: Set<string>): boolean {
  return hashes.length > 0 && hashes.every((h) => viewed.has(h));
}

/**
 * The walking order: required groups first, optional ones after. The next
 * group is the first unfinished one after `from`, wrapping around.
 */
export function nextOpen(order: number[], from: number, done: (i: number) => boolean): number | undefined {
  const pos = order.indexOf(from);
  const rest = [...order.slice(pos + 1), ...order.slice(0, Math.max(pos, 0))];
  return rest.find((i) => i !== from && !done(i));
}

/**
 * Saved drafts back onto the current diff: a draft whose line is still a
 * new-side line of the diff comes back, the others are reported as lost.
 */
export function restoreDrafts(
  saved: ReviewComment[],
  files: DiffFile[],
): { kept: Record<string, ReviewComment>; lost: ReviewComment[] } {
  const lines = new Set<string>();
  for (const f of files) {
    for (const h of f.hunks) {
      for (const l of h.lines) if (l.newLineNo !== null) lines.add(lineKey(f.path, l.newLineNo));
    }
  }
  const kept: Record<string, ReviewComment> = {};
  const lost: ReviewComment[] = [];
  for (const c of saved) {
    const key = lineKey(c.path, c.line);
    if (lines.has(key)) kept[key] = c;
    else lost.push(c);
  }
  return { kept, lost };
}
