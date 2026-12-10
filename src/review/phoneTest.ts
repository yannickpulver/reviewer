import { existsSync, readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { claudeArgs, claudeEnvelopeError, extractJsonObject } from "../group/claude.js";
import type { PullMeta } from "../host/types.js";
import { findTicket, type Ticket } from "../ticket/jira.js";
import { runCommand, type Runner } from "../util/exec.js";
import { PLAIN_WRITING } from "./writing.js";

export type Platform = "android" | "ios";
export const PLATFORMS: Platform[] = ["android", "ios"];

/**
 * - ok: works as the PR/ticket says
 * - issue: reachable, but something is wrong
 * - blocked: couldn't get there (build failed, login needed, no test data)
 */
export type PhoneStepStatus = "ok" | "issue" | "blocked";

export interface PhoneStep {
  title: string;
  status: PhoneStepStatus;
  /** One short sentence: what the screen shows, or what went wrong. */
  note: string;
  /** File name of the screenshot in the run's folder, when there is one. */
  shot?: string;
  /** The acceptance criterion this step checks ("AC1"), when it checks one. */
  ac?: string;
}

/** Result of a phone test: Claude built the PR, clicked through it, took screenshots. */
export interface PhoneTest {
  /** "Pixel 8 (emulator-5554)", "iPhone 17 Pro (iOS 26.4)" */
  device: string;
  summary: string;
  steps: PhoneStep[];
}

const STATUSES = new Set<PhoneStepStatus>(["ok", "issue", "blocked"]);

/** Screenshot names Claude may write and the server serves: no paths, PNG only. */
export const SHOT_NAME = /^[\w-]+\.png$/;

/** What Claude writes, one line, before each larger step; the UI shows it while running. */
export const STATUS_FILE = "status.txt";

/** Tools for the phone test: the shell drives gradle and adb, Read looks at screenshots. */
const PHONE_TOOLS = "Bash,Read,Grep,Glob";

/** Diff text beyond this goes; Claude reads the checkout for the rest. */
const MAX_DIFF_CHARS = 120_000;

export interface PhoneTestInput {
  platform: Platform;
  meta: Pick<PullMeta, "title" | "description" | "headRef" | "headSha">;
  diffText: string;
  /** Local checkout of the reviewed repo: the build needs it. */
  repoRoot: string;
  /** The run's folder from `prepareRunDir`: screenshots, status line, worktree. */
  runDir: string;
  /** The Jira ticket, when the AC check already found it; looked up otherwise. */
  ticket?: Ticket | null;
  model?: string;
  /** Short progress lines for the UI ("Waiting for the device", "Preparing the checkout"). */
  onPhase?: (phase: string) => void;
}

// One device per platform, one test at a time on it: queued reviews wait their turn.
const deviceQueues: Record<Platform, Promise<unknown>> = { android: Promise.resolve(), ios: Promise.resolve() };

/**
 * Build the PR's app, install it on the running Android device or iOS
 * simulator, let Claude click through what the PR/ticket changes and take
 * screenshots. Runs in a detached worktree at the PR head unless the checkout
 * already is there.
 */
export function phoneTest(input: PhoneTestInput, run: Runner = runCommand): Promise<PhoneTest> {
  input.onPhase?.("Waiting for the device");
  const result = deviceQueues[input.platform].then(() => runPhoneTest(input, run));
  deviceQueues[input.platform] = result.catch(() => {});
  return result;
}

async function runPhoneTest(input: PhoneTestInput, run: Runner): Promise<PhoneTest> {
  const { meta, repoRoot, runDir, onPhase } = input;
  onPhase?.("Looking for a device");
  const device = await pickDevice(input.platform, run);

  onPhase?.("Looking up the ticket");
  const ticket = input.ticket !== undefined ? input.ticket : await findTicket(meta, run).catch(() => null);

  onPhase?.("Preparing the checkout");
  const checkout = await checkoutAtHead(repoRoot, meta, join(runDir, "checkout"), run);
  try {
    onPhase?.("Claude is building and testing the app");
    const args = phoneArgs(input.model);
    const prompt = buildPrompt({ ...input, ticket, device, checkout: checkout.dir });
    const { stdout } = await run("claude", args, prompt, { cwd: checkout.dir });
    const env = JSON.parse(stdout) as { result?: unknown; is_error?: boolean };
    if (env.is_error || typeof env.result !== "string") {
      throw new Error(claudeEnvelopeError(env as { result?: string }));
    }
    const shots = await listShots(runDir);
    return parsePhoneTest(extractJsonObject(env.result), device.label, new Set(shots));
  } finally {
    await checkout.cleanup();
  }
}

interface Device {
  /** adb serial or simulator UDID */
  serial: string;
  label: string;
}

export function pickDevice(platform: Platform, run: Runner): Promise<Device> {
  return platform === "ios" ? pickSimulator(run) : pickAndroid(run);
}

/** The first device `adb devices` lists as ready, with its model name. */
async function pickAndroid(run: Runner): Promise<Device> {
  let out: string;
  try {
    out = (await run("adb", ["devices"])).stdout;
  } catch {
    throw new Error("adb not found. Install the Android SDK platform tools.");
  }
  const serial = out
    .split("\n")
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .find(([, state]) => state === "device")?.[0];
  if (!serial) throw new Error("No Android device found. Start an emulator or connect a phone, then try again.");
  const model = await run("adb", ["-s", serial, "shell", "getprop", "ro.product.model"])
    .then((r) => r.stdout.trim())
    .catch(() => "");
  return { serial, label: model ? `${model} (${serial})` : serial };
}

/** The first booted iOS simulator, newest runtime first. */
async function pickSimulator(run: Runner): Promise<Device> {
  let out: string;
  try {
    out = (await run("xcrun", ["simctl", "list", "devices", "booted", "-j"])).stdout;
  } catch {
    throw new Error("xcrun simctl not found. Install Xcode.");
  }
  const runtimes = (JSON.parse(out) as { devices?: Record<string, { udid: string; name: string; state: string }[]> })
    .devices ?? {};
  const booted = Object.entries(runtimes)
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .flatMap(([runtime, devices]) =>
      devices
        .filter((d) => d.state === "Booted")
        .map((d) => ({ ...d, os: runtime.split(".").pop()!.replace(/^iOS-/, "iOS ").replace(/-/g, ".") })),
    );
  const sim = booted[0];
  if (!sim) throw new Error("No booted iOS simulator found. Start one in the Simulator app, then try again.");
  // Simulators named after their runtime ("iPhone 18 Pro (iOS 27.2)") need no second one.
  return { serial: sim.udid, label: sim.name.includes(sim.os) ? sim.name : `${sim.name} (${sim.os})` };
}

/**
 * A checkout at the PR head: the repo itself when it's there already (fast,
 * incremental build), else a detached worktree next to the screenshots.
 */
async function checkoutAtHead(
  repoRoot: string,
  meta: Pick<PullMeta, "headSha" | "headRef">,
  dir: string,
  run: Runner,
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const git = (...args: string[]) => run("git", ["-C", repoRoot, ...args]);
  const head = (await git("rev-parse", "HEAD")).stdout.trim();
  const dirty = (await git("status", "--porcelain", "--untracked-files=no")).stdout.trim();
  if (head === meta.headSha && !dirty) return { dir: repoRoot, cleanup: async () => {} };

  const has = () => git("cat-file", "-e", `${meta.headSha}^{commit}`).then(() => true, () => false);
  if (!(await has())) {
    // By SHA first (works for forks on GitHub), else the branch.
    await git("fetch", "origin", meta.headSha).catch(() => git("fetch", "origin", meta.headRef));
    if (!(await has())) throw new Error(`Couldn't fetch the PR head ${meta.headSha.slice(0, 10)}.`);
  }
  await git("worktree", "add", "--detach", dir, meta.headSha);
  return {
    dir,
    cleanup: async () => {
      await git("worktree", "remove", "--force", dir).catch(() => rm(dir, { recursive: true, force: true }));
    },
  };
}

/** Screenshots of a run so far, in the order Claude numbered them. */
export async function listShots(runDir: string): Promise<string[]> {
  const names = await readdir(shotsDir(runDir)).catch(() => [] as string[]);
  return names.filter((n) => SHOT_NAME.test(n)).sort();
}

export const shotsDir = (runDir: string) => join(runDir, "shots");

/** Empty the run's folder for a new run: screenshots in `shots/`, the status line, the worktree. */
export async function prepareRunDir(runDir: string): Promise<void> {
  await rm(runDir, { recursive: true, force: true });
  await mkdir(shotsDir(runDir), { recursive: true });
}

/** The line Claude last wrote about what it's doing, if any. */
export async function readStatus(runDir: string): Promise<string | undefined> {
  const line = await readFile(join(runDir, STATUS_FILE), "utf8").catch(() => "");
  return line.trim().split("\n").pop()?.slice(0, 200) || undefined;
}

/**
 * The platforms the checkout has an app for: Gradle settings for Android, an
 * Xcode project, workspace or Tuist manifest for iOS. Up to two folders down,
 * for monorepos that keep the app in e.g. `app/` and `app/iosApp/`.
 */
export function appPlatforms(root: string): Platform[] {
  const isAndroid = (name: string) => name === "settings.gradle.kts" || name === "settings.gradle";
  const isIos = (name: string) => /\.(xcodeproj|xcworkspace)$/.test(name) || name === "Project.swift";
  const skip = new Set(["node_modules", "build", "DerivedData", "Pods"]);
  const names: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      names.push(e.name);
      if (depth < 2 && e.isDirectory() && !e.name.startsWith(".") && !skip.has(e.name) && !isIos(e.name)) {
        walk(join(dir, e.name), depth + 1);
      }
    }
  };
  walk(root, 0);
  const out: Platform[] = [];
  if (names.some(isAndroid)) out.push("android");
  if (names.some(isIos)) out.push("ios");
  return out;
}

/** claudeArgs with a shell: gradle, adb and screenshots need it. Still no MCP servers, settings or hooks. */
export function phoneArgs(model?: string): string[] {
  const args = claudeArgs(model);
  args[args.indexOf("--tools") + 1] = PHONE_TOOLS;
  return [...args, "--allowedTools", PHONE_TOOLS];
}

interface RawStep {
  title?: unknown;
  status?: unknown;
  note?: unknown;
  shot?: unknown;
  ac?: unknown;
}

/** Validate Claude's (untrusted) answer; keeps only screenshots that exist. */
export function parsePhoneTest(raw: unknown, device: string, shots: Set<string>): PhoneTest {
  const r = (raw ?? {}) as { summary?: unknown; steps?: unknown };
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const steps: PhoneStep[] = [];
  for (const item of Array.isArray(r.steps) ? r.steps : []) {
    if (!item || typeof item !== "object") continue;
    const s = item as RawStep;
    const title = text(s.title);
    if (!title) continue;
    const shot = text(s.shot).split("/").pop() ?? "";
    const ac = text(s.ac);
    steps.push({
      title,
      status: STATUSES.has(s.status as PhoneStepStatus) ? (s.status as PhoneStepStatus) : "issue",
      note: text(s.note),
      ...(shots.has(shot) ? { shot } : {}),
      ...(ac && ac.length <= 12 ? { ac } : {}),
    });
  }
  // Screenshots Claude took but didn't mention still belong to the run.
  const used = new Set(steps.map((s) => s.shot));
  for (const shot of [...shots].sort()) {
    if (!used.has(shot)) steps.push({ title: shot.replace(/^\d+-/, "").replace(/\.png$/, "").replace(/-/g, " "), status: "ok", note: "", shot });
  }
  const issues = steps.filter((s) => s.status !== "ok").length;
  return {
    device,
    summary: text(r.summary) || (issues ? `${issues} of ${steps.length} steps need a look` : `${steps.length} steps, all fine`),
    steps,
  };
}

function ticketBlock(ticket: Ticket): string {
  const parent = ticket.parent
    ? `\n\nParent story: ${ticket.parent.key} — ${ticket.parent.summary}\n${ticket.parent.description || "(empty)"}`
    : "";
  return `Jira ticket: ${ticket.key} — ${ticket.summary}\n${ticket.description || "(empty)"}${parent}`;
}

const NAMES: Record<Platform, string> = { android: "Android", ios: "iOS" };

/** Setup lines and steps 1, 2 and 4 of the prompt: build, launch, drive. */
function platformSteps(platform: Platform, device: Device, shots: string, runDir: string): { setup: string; build: string; drive: string } {
  if (platform === "android") {
    return {
      setup: `- Device: ${device.label}. Run \`export ANDROID_SERIAL=${device.serial}\` in every shell call that uses adb or gradle.`,
      build: `1. Find the Gradle build (\`settings.gradle.kts\`, possibly in a subfolder such as \`app/\`; run \`./gradlew\` from there), the app module (plugin \`com.android.application\`) and its debug variant. With flavors, pick the one meant for development or staging. Build and install it with \`./gradlew :<module>:install<Variant>\`. If the build fails twice, stop and report it.
2. Launch the app (\`adb shell monkey -p <applicationId> -c android.intent.category.LAUNCHER 1\`).`,
      drive: `4. Drive the app with adb:
   - Screen content and bounds: \`adb shell uiautomator dump /sdcard/ui.xml >/dev/null && adb exec-out cat /sdcard/ui.xml\`. Tap the center of an element's bounds: \`adb shell input tap X Y\`. Also \`input text\`, \`input swipe\`, \`input keyevent KEYCODE_BACK\`. If the dump fails while the app animates, retry.
   - Wait for the screen by polling the dump, not with long sleeps.
   - Screenshot: \`adb exec-out screencap -p > ${shots}/NN-slug.png\`, then Read the file to see what's on screen. One screenshot per check, showing its result.`,
    };
  }
  const udid = device.serial;
  return {
    setup: `- Simulator: ${device.label}, UDID ${udid}. Use this UDID in every simctl, xcodebuild and maestro call, never \`booted\`.`,
    build: `1. Find the iOS app: an \`.xcworkspace\` or \`.xcodeproj\` (with Tuist, a \`Project.swift\`: run \`tuist install\` and \`tuist generate --no-open\` first) and the app scheme meant for development or staging. README or CLAUDE.md often say how. Build with \`xcodebuild -workspace|-project … -scheme … -configuration Debug -destination 'id=${udid}' -derivedDataPath ${join(runDir, "derived")} build\`, pipe the output through \`tail -40\`. Kotlin Multiplatform builds the shared framework inside that step, which takes a while. If the build fails twice, stop and report it.
2. Install and launch: \`xcrun simctl install ${udid} <path to the .app under derived/Build/Products>\`, then \`xcrun simctl launch ${udid} <bundle id>\` (the bundle id is in the .app's Info.plist).`,
    drive: `4. Drive the app with maestro (it talks to the simulator; the first call takes up to a minute):
   - Screen content and bounds: \`maestro --device ${udid} hierarchy\` (JSON; bounds are in points). Keep the output short, e.g. pipe it through \`grep -E '"(text|accessibilityText|bounds)"' | grep -v '""'\`.
   - Tap, type, scroll and go back with a small flow file per action, e.g. write \`${join(runDir, "step.yaml")}\` with
     \`appId: <bundle id>\`, a line \`---\` and then \`- tapOn: "Weiter"\` (or \`- tapOn: { point: "50%,80%" }\`, \`- inputText: "…"\`, \`- scroll\`, \`- swipe: { direction: RIGHT }\`), and run \`maestro --device ${udid} test ${join(runDir, "step.yaml")}\`. Several actions fit in one flow. \`- extendedWaitUntil: { visible: "…", timeout: 10000 }\` waits for a screen.
   - Screenshot: \`xcrun simctl io ${udid} screenshot ${shots}/NN-slug.png\`, then Read the file to see what's on screen. One screenshot per check, showing its result.
   - System alerts (notifications, location): allow them when the check needs it, else dismiss them.`,
  };
}

function buildPrompt(input: PhoneTestInput & { ticket: Ticket | null; device: Device; checkout: string }): string {
  const { meta, ticket, device, checkout, repoRoot, runDir, platform } = input;
  const shots = shotsDir(runDir);
  const steps = platformSteps(platform, device, shots, runDir);
  const diff =
    input.diffText.length > MAX_DIFF_CHARS
      ? `${input.diffText.slice(0, MAX_DIFF_CHARS)}\n… (diff cut, read the checkout for the rest)`
      : input.diffText;
  const lang = ticket ? "the ticket's language" : "English";

  return `You are a manual tester. Build this pull request's ${NAMES[platform]} app, install it on the ${platform === "ios" ? "simulator" : "device"}, click through what the PR changes and take a screenshot of each thing you check. The reviewer reads your screenshots instead of testing themselves.

PR: ${meta.title}
Description:
${meta.description.trim() || "(empty)"}
${ticket ? `\n${ticketBlock(ticket)}\n` : ""}
Setup:
- Working directory: ${checkout}, the PR's code at ${meta.headSha.slice(0, 10)}. Don't change tracked files.${checkout !== repoRoot ? `\n- Gitignored files the build needs (local.properties, google-services.json, keystore or secret properties, .env) may be missing here. Copy them from the main checkout at ${repoRoot}.` : ""}
${steps.setup}
- Screenshots go to ${shots}, named \`01-short-slug.png\`, \`02-…\`, in the order you take them.
- Before each larger step (building, installing, each check), write one short line about it to ${join(runDir, STATUS_FILE)}, e.g. \`echo "Building the debug app" > …\`. The reviewer watches it.

Steps:
${steps.build}
3. Plan 2 to 8 checks: what a tester clicks through to see this PR's change on ${NAMES[platform]}${ticket ? ", one per acceptance criterion the PR covers" : ""}. Skip what only the code shows.
${steps.drive}
5. Login or test data: look for test accounts in README, docs, CLAUDE.md, .env.example or fastlane metadata. Without one, take a screenshot of the login screen and report the remaining checks as blocked. Never buy anything, message real people or delete data.
6. Leave the app on its start screen when you're done.

Status per step: "ok" (works as described), "issue" (reachable, but wrong: name what's wrong), "blocked" (couldn't get there, say why).

Write titles and notes in ${lang}. "title": what you checked, a few words. "note": one short sentence about what the screenshot shows or what went wrong.

${PLAIN_WRITING}

Output JSON only:
{ "summary": "<one line, e.g. '4 checks, empty state shows the old text'>", "steps": [{ "title": "...", "status": "ok" | "issue" | "blocked", "note": "...", "shot": "01-short-slug.png", "ac": "AC1" }] }
Leave out "shot" for a step without screenshot and "ac" when the step checks no numbered criterion.

Unified diff:
${diff}`;
}
