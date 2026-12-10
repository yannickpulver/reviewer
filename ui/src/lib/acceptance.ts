import type { PhoneRun, PhoneStep, Platform } from "@/types";

/** "AC 1", "ac1", "AC-1" → "1"; "AK 2.1" → "2.1"; anything else lowercased without spaces. */
export function acKey(id: string): string {
  const s = id.toLowerCase().replace(/[\s_-]+/g, "");
  return s.match(/^[a-z]*(\d+(?:\.\d+)*)$/)?.[1] ?? s;
}

/** A phone test step with the run it came from. */
export interface DeviceStep extends PhoneStep {
  platform: Platform;
  /** Index among the run's steps that have a screenshot, for the lightbox. */
  shotIndex?: number;
}

/**
 * The finished runs' steps, split into those that prove a criterion (by its id)
 * and the rest. `ids` are the criteria's ids as the ticket writes them.
 */
export function stepsByCriterion(
  runs: PhoneRun[],
  ids: (string | undefined)[],
): { byId: Map<string, DeviceStep[]>; other: DeviceStep[] } {
  const known = new Set(ids.filter((id): id is string => !!id).map(acKey));
  const byId = new Map<string, DeviceStep[]>();
  const other: DeviceStep[] = [];
  for (const run of runs) {
    let shotIndex = 0;
    for (const step of run.result?.steps ?? []) {
      const s: DeviceStep = { ...step, platform: run.platform, ...(step.shot ? { shotIndex: shotIndex++ } : {}) };
      const key = step.ac ? acKey(step.ac) : null;
      if (key && known.has(key)) byId.set(key, [...(byId.get(key) ?? []), s]);
      else other.push(s);
    }
  }
  return { byId, other };
}
