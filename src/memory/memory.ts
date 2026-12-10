import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { DiffFile } from "../diff/types.js";
import type { Grouping } from "../group/types.js";
import { buildLineMap, carryGrouping, newHunks, remapFindings, type CarryResult } from "../refresh/remap.js";
import type { AcCheck } from "../review/acCheck.js";
import type { ArchitectFinding, ArchitectReview } from "../review/architect.js";
import type { PhoneTest, Platform } from "../review/phoneTest.js";
import { writeJsonAtomic } from "../server/store.js";

/**
 * What Claude found on a PR/MR, kept between runs so the next `reviewer` run
 * starts from it instead of from zero. Each result remembers the diff it was
 * made on: the next run reuses it as is when the diff is the same, and only
 * looks at the new hunks when there are new commits.
 */
export interface Memory {
  /** The diffs the results were made on, by hash, so a diff shared by several results is stored once. */
  diffs: Record<string, string>;
  grouping?: { diff: string; grouping: Grouping };
  architect?: { diff: string; review: ArchitectReview };
  /** `check` is null when the PR/MR named no ticket. */
  acCheck?: { diff: string; check: AcCheck | null };
  /** The last phone test per platform, with the commit it ran on. */
  phone?: Partial<Record<Platform, { headSha: string; result: PhoneTest }>>;
}

/** Title of the group that collects hunks from files that are new since the last run. */
export const NEW_COMMITS = "New commits";

export const emptyMemory = (): Memory => ({ diffs: {} });

const memoryFile = (dir: string, key: string) => join(dir, `${key}.memory.json`);

/** Where a PR/MR's phone test screenshots live, next to its memory. */
export const phoneDirOf = (dir: string, key: string) => join(dir, key, "phone");

export async function loadMemory(dir: string, key: string): Promise<Memory> {
  try {
    const raw = JSON.parse(await readFile(memoryFile(dir, key), "utf8")) as Partial<Memory>;
    if (!raw || typeof raw !== "object" || !raw.diffs || typeof raw.diffs !== "object") return emptyMemory();
    return raw as Memory;
  } catch {
    return emptyMemory();
  }
}

/** Save, dropping diffs no result refers to anymore. */
export function saveMemory(dir: string, key: string, memory: Memory): Promise<void> {
  const used = new Set([memory.grouping?.diff, memory.architect?.diff, memory.acCheck?.diff]);
  const diffs = Object.fromEntries(Object.entries(memory.diffs).filter(([hash]) => used.has(hash)));
  return writeJsonAtomic(memoryFile(dir, key), { ...memory, diffs });
}

/** Store `diffText` in `memory` and return the hash results refer to it by. */
export function rememberDiff(memory: Memory, diffText: string): string {
  const hash = createHash("sha1").update(diffText).digest("hex").slice(0, 16);
  memory.diffs[hash] = diffText;
  return hash;
}

/** The earlier diff behind a result, parsed; null when it's the same as `diffText`. */
function earlier(memory: Memory, hash: string, diffText: string): DiffFile[] | null | undefined {
  const text = memory.diffs[hash];
  if (text === undefined) return undefined;
  return text === diffText ? null : parseUnifiedDiff(text).files;
}

export type GroupingRecall =
  | { kind: "same"; grouping: Grouping }
  /**
   * `carried.grouping` puts hunks of files that are new since the last run in
   * one group; `rest` is the grouping without it, and `fresh` those files, to
   * group with Claude.
   */
  | { kind: "carried"; carried: CarryResult; rest: Grouping; fresh: DiffFile[] };

/** The last run's grouping, as is or carried onto the new diff. */
export function recallGrouping(memory: Memory, diffText: string, files: DiffFile[]): GroupingRecall | null {
  const prev = memory.grouping;
  if (!prev) return null;
  const old = earlier(memory, prev.diff, diffText);
  if (old === undefined) return null;
  if (old === null) return { kind: "same", grouping: prev.grouping };
  const carried = carryGrouping(prev.grouping, old, files, NEW_COMMITS);
  const freshRefs = new Set(carried.fresh);
  const fresh = files
    .map((f) => ({ ...f, hunks: f.hunks.filter((h) => freshRefs.has(`${f.path}:${h.id}`)) }))
    .filter((f) => f.hunks.length > 0);
  const groups = carried.grouping.groups.filter((g) => !g.hunks.some((r) => freshRefs.has(r)));
  return { kind: "carried", carried, rest: { ...carried.grouping, groups }, fresh };
}

export interface ArchitectRecall {
  /** The last review, its findings moved onto the new diff; ones whose line is gone are stale. */
  review: ArchitectReview;
  stale: number;
  /** Hunks the last review hasn't seen; empty when the diff is the same. */
  delta: DiffFile[];
}

export function recallArchitect(memory: Memory, diffText: string, files: DiffFile[]): ArchitectRecall | null {
  const prev = memory.architect;
  if (!prev) return null;
  const old = earlier(memory, prev.diff, diffText);
  if (old === undefined) return null;
  if (old === null) return { review: prev.review, stale: 0, delta: [] };
  const { findings, stale } = remapFindings(prev.review.findings, buildLineMap(old, files), files);
  // Recount: findings that went stale no longer count towards the verdict.
  const review = mergeFollowUp({ ...prev.review, findings }, { verdict: "clean", summary: "", findings: [] });
  return { review, stale, delta: newHunks(old, files) };
}

/** The last AC check; `same` when it was made on this exact diff. */
export function recallAcCheck(memory: Memory, diffText: string): { check: AcCheck | null; same: boolean } | null {
  const prev = memory.acCheck;
  if (!prev || memory.diffs[prev.diff] === undefined) return null;
  return { check: prev.check, same: memory.diffs[prev.diff] === diffText };
}

/**
 * The last review plus a follow-up on the new hunks. New findings go after the
 * old ones, so the indexes of findings you adopted or dismissed stay valid.
 */
export function mergeFollowUp(prev: ArchitectReview, next: ArchitectReview): ArchitectReview {
  const findings = [...prev.findings, ...next.findings];
  const open = findings.filter((f) => !f.stale);
  const stage = prev.stage ?? next.stage;
  return {
    verdict: open.length > 0 ? "issues" : "clean",
    summary: tally(open),
    findings,
    ...(stage ? { stage } : {}),
  };
}

function tally(findings: ArchitectFinding[]): string {
  if (findings.length === 0) return "No blocking issues found.";
  const counts = new Map<string, number>();
  for (const f of findings) counts.set(f.severity, (counts.get(f.severity) ?? 0) + 1);
  return [...counts].map(([severity, n]) => `${n} ${severity}${severity === "nit" && n > 1 ? "s" : ""}`).join(", ");
}
