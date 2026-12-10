import type { DiffFile } from "../diff/types.js";
import { sortByImportance } from "./grouping.js";
import type { Group, Grouping } from "./types.js";

/**
 * Files nobody needs to read line by line, recognised by path alone, so the
 * decision doesn't depend on Claude. Checked in order; the first match names
 * the reason.
 */
const NOISE: { reason: string; test: RegExp }[] = [
  {
    reason: "Lockfile",
    test: /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Podfile\.lock|Cartfile\.resolved|Package\.resolved|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|go\.sum|mix\.lock|pubspec\.lock|gradle\.lockfile|flake\.lock|[^/]+\.lockfile)$/,
  },
  { reason: "Snapshot", test: /(^|\/)__snapshots__\/|\.snap$|(^|\/)snapshots?\/.+\.(png|json|txt)$/ },
  {
    reason: "Generated",
    test: /(^|\/)(generated|__generated__|gen)\/|\.(g|freezed|gr|pb|pb\.gw)\.(dart|go|ts|kt|swift)$|\.generated\.\w+$|\.min\.(js|css)$|\.map$|(^|\/)(dist|build)\//,
  },
];

/**
 * Files where a small diff can do real damage. They are never optional, even
 * when Claude calls the group low-signal or the path looks like noise.
 */
const RISKY: { reason: string; test: RegExp }[] = [
  { reason: "CI config", test: /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|\.gitlab\/|Jenkinsfile$|\.circleci\/|bitrise\.yml$|fastlane\/)/ },
  { reason: "Migration", test: /(^|\/)migrations?\/|\.sql$/i },
  { reason: "Permissions", test: /(^|\/)(AndroidManifest\.xml|Info\.plist|[^/]+\.entitlements|PrivacyInfo\.xcprivacy)$/ },
  { reason: "Build config", test: /(^|\/)(build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|proguard-rules\.pro|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|Makefile|Package\.swift|Podfile|Project\.swift|vite\.config\.\w+|tsconfig[^/]*\.json)$/ },
  { reason: "Secrets", test: /(^|\/)\.env(\.|$)|(^|\/)(secrets?|credentials)\b/i },
  { reason: "Security", test: /(auth(?!or)|security|permission|crypto|password|credential|firestore\.rules|storage\.rules)/i },
];

export function noiseReason(path: string): string | null {
  return NOISE.find((n) => n.test.test(path))?.reason ?? null;
}

export function riskReason(path: string): string | null {
  return RISKY.find((r) => r.test.test(path))?.reason ?? null;
}

const pathOf = (ref: string) => ref.slice(0, ref.lastIndexOf(":"));

/**
 * Apply the review rules Claude can't be trusted with alone:
 * - hunks in noise files (lockfiles, snapshots, generated code) move into one
 *   optional group per reason, wherever Claude put them;
 * - a group touching a risky file (CI, migrations, permissions, build config,
 *   auth) is never optional and gets a check naming the file.
 */
export function applyReviewPolicy(grouping: Grouping, files: DiffFile[]): Grouping {
  const known = new Set(files.map((f) => f.path));
  const noise = new Map<string, string[]>();
  const pull = (refs: string[]) =>
    refs.filter((ref) => {
      const path = pathOf(ref);
      const reason = known.has(path) && !riskReason(path) ? noiseReason(path) : null;
      if (!reason) return true;
      noise.set(reason, [...(noise.get(reason) ?? []), ref]);
      return false;
    });

  const groups: Group[] = [];
  for (const g of grouping.groups) {
    const hunks = pull(g.hunks);
    if (hunks.length === 0) continue;
    const risky = [...new Set(hunks.map(pathOf))]
      .map((path) => ({ path, reason: riskReason(path) }))
      .filter((r): r is { path: string; reason: string } => r.reason !== null);
    if (risky.length === 0) {
      groups.push({ ...g, hunks });
      continue;
    }
    const { optional: _optional, ...rest } = g;
    const first = risky[0]!;
    const check = `Touches ${first.reason.toLowerCase()}: ${first.path.split("/").pop()}${risky.length > 1 ? ` (+${risky.length - 1} more)` : ""}`;
    groups.push({
      ...rest,
      importance: g.importance === "low" ? "medium" : g.importance,
      checks: [check, ...(g.checks ?? [])].slice(0, 3),
      hunks,
    });
  }

  const ungrouped = pull(grouping.ungrouped);
  for (const [reason, hunks] of noise) {
    groups.push({
      title: NOISE_TITLES[reason] ?? reason,
      importance: "low",
      summary: "Matched by file path, not by Claude.",
      optional: reason,
      hunks,
    });
  }
  return sortByImportance({ groups, ungrouped });
}

const NOISE_TITLES: Record<string, string> = {
  Lockfile: "Lockfiles",
  Snapshot: "Snapshots",
  Generated: "Generated files",
};
