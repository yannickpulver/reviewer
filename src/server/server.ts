import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { parseUnifiedDiff } from "../diff/parse.js";
import { renderDiff } from "../diff/render.js";
import type { DiffFile } from "../diff/types.js";
import type { Grouping } from "../group/types.js";
import type { Host, PullMeta } from "../host/types.js";
import {
  emptyMemory,
  loadMemory,
  mergeFollowUp,
  phoneDirOf,
  recallAcCheck,
  recallArchitect,
  rememberDiff,
  saveMemory,
  type Memory,
} from "../memory/memory.js";
import { refreshDiff } from "../refresh/localDiff.js";
import {
  buildLineMap,
  carryGrouping,
  keepHunks,
  newHunks,
  remapExisting,
  remapFindings,
} from "../refresh/remap.js";
import { acCheck, type AcCheck } from "../review/acCheck.js";
import { architectReview, type ArchitectReview } from "../review/architect.js";
import { mergeVerdict, type CheckState, type MergeVerdict } from "../review/mergeVerdict.js";
import {
  appPlatforms,
  listShots,
  phoneTest,
  PLATFORMS,
  prepareRunDir,
  readStatus,
  SHOT_NAME,
  shotsDir,
  type PhoneTest,
  type Platform,
} from "../review/phoneTest.js";
import { reviewedRepoRoot } from "../review/repo.js";
import { runCommand } from "../util/exec.js";
import { askClaude, type AskInput } from "./ask.js";
import { findUiDist } from "./paths.js";
import { defaultStateDir, loadReview, parseSaved, reviewKey, saveReview, type SavedReview } from "./store.js";
import type {
  BuildingState,
  FileContext,
  PhoneRun,
  PhoneTestResponse,
  QueueEntry,
  QueueStatus,
  ReactBody,
  ReadyState,
  RefreshResponse,
  RefreshSummary,
  ReviewApiResponse,
  ReviewPayload,
  ScopeBody,
  SubmitBody,
  VerdictBody,
  VerdictResponse,
} from "./payload.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

export interface ReviewOptions {
  /** Claude model to use for the architect review; omit to use the CLI default. */
  model?: string;
  /** Where drafts and viewed hunks are kept between runs; defaults to the XDG state dir. */
  stateDir?: string;
}

/** Drives one review: the CLI pipeline reports into it, the UI reads from it. */
export interface SessionHandle {
  setProgress: (update: Omit<BuildingState, "status">) => void;
  /** Marks the review ready; `diffText` is stashed for the architect review. */
  setPayload: (payload: Omit<ReviewPayload, "rev">, diffText: string) => void;
  /**
   * Swaps the real grouping in once Claude returns, unless a refresh moved on.
   * With `remember`, the next run on the same diff reuses it.
   */
  setGrouping: (grouping: Grouping, remember?: boolean) => void;
  setError: (message: string) => void;
  /**
   * Load what Claude found on this PR/MR in earlier runs. Call before starting
   * the checks: they build on it.
   */
  loadMemory: (meta: PullMeta) => Promise<Memory>;
  /**
   * Kick off the architect review early (e.g. in parallel with grouping).
   * Settles once it's done or failed, so a queue can wait for it; never rejects.
   */
  startArchitect: (diffText: string, files: DiffFile[]) => Promise<void>;
  /**
   * Look up the PR/MR's Jira ticket and check its acceptance criteria against
   * the diff. Settles like `startArchitect`; never rejects.
   */
  startAcCheck: () => Promise<void>;
}

export interface ServerHandle extends RunningServer {
  /** One per queued PR/MR, in queue order. */
  sessions: SessionHandle[];
}

/** A PR/MR to serve, with what the picker already knew about it. */
export interface QueueItem {
  host: Host;
  /** Shown in the queue until the review's own metadata has loaded. */
  label?: { id: number; title: string; author: string };
}

/**
 * Swap a freshly computed grouping into a ready state. `atRev` is the rev the
 * grouping was computed against: if the diff has been refreshed since — or a
 * refresh is in flight right now (`refreshInFlight`) and about to replace the
 * diff — the grouping describes hunks that may no longer exist, so it is
 * dropped and only the pending marker is cleared.
 */
export function applyGrouping(
  state: ReadyState,
  grouping: Grouping,
  atRev: number,
  refreshInFlight = false,
): { state: ReadyState; dropped: boolean } {
  const { groupingPending: _pending, ...rest } = state;
  if (refreshInFlight || state.rev !== atRev) return { state: rest, dropped: true };
  return { state: { ...rest, grouping, rev: state.rev + 1 }, dropped: false };
}

/**
 * One row of GET /api/queue: the picker's label until the review's own meta is
 * in, and the merge verdict's level once the review is ready.
 */
export function queueEntry(
  slot: number,
  label: QueueItem["label"],
  state: ReviewApiResponse,
  submitted: string | null,
  verdict: MergeVerdict | null = null,
): QueueEntry {
  const meta = state.status === "ready" ? state.meta : undefined;
  const status: QueueStatus =
    state.status === "building"
      ? "fetching"
      : state.status === "error"
        ? "error"
        : state.groupingPending
          ? "grouping"
          : "ready";
  return {
    slot,
    id: meta?.id ?? label?.id ?? 0,
    title: meta?.title ?? label?.title ?? "",
    author: meta?.author ?? label?.author ?? "",
    status,
    ...(submitted ? { submitted } : {}),
    ...(state.status === "ready" && verdict ? { verdict: verdict.level } : {}),
    ...(state.status === "ready" && !state.groupingPending ? { size: reviewSize(state) } : {}),
  };
}

/** Changed lines in the groups you have to read, and in the optional ones. */
export function reviewSize(payload: Pick<ReviewPayload, "files" | "grouping">): QueueEntry["size"] & {} {
  const lines = new Map<string, number>();
  for (const f of payload.files) {
    for (const h of f.hunks) {
      lines.set(`${f.path}:${h.id}`, h.lines.filter((l) => l.type !== "context").length);
    }
  }
  const sum = (refs: string[]) => refs.reduce((n, r) => n + (lines.get(r) ?? 0), 0);
  const { groups, ungrouped } = payload.grouping;
  return {
    must: sum(groups.filter((g) => !g.optional).flatMap((g) => g.hunks)) + sum(ungrouped),
    optional: sum(groups.filter((g) => g.optional).flatMap((g) => g.hunks)),
  };
}

/**
 * Start the local review server on a free ephemeral port (or `preferredPort`),
 * bound to 127.0.0.1. Serves the built UI and one review API per queued PR/MR
 * under `/api/s/<slot>/`. The reviews aren't known yet — the caller reports
 * progress via each session handle and hands off the payload once its
 * pipeline completes.
 */
export function startServer(
  items: QueueItem[],
  preferredPort = 0,
  reviewOptions: ReviewOptions = {},
): Promise<ServerHandle> {
  const uiDist = findUiDist();
  const app = new Hono();

  const sessions = items.map((item) => createSession(item.host, reviewOptions));
  sessions.forEach((s, slot) => app.route(`/api/s/${slot}`, s.app));

  app.get("/api/queue", (c) =>
    c.json(
      sessions.map((s, slot) =>
        queueEntry(slot, items[slot]!.label, s.state(), s.submitted(), s.verdict()),
      ),
    ),
  );

  app.get("/*", async (c) => {
    const res = await serveAsset(uiDist, c.req.path);
    if (!res) return c.notFound();
    return c.newResponse(new Uint8Array(res.body), 200, { "Content-Type": res.type });
  });

  return new Promise((resolve) => {
    const server = serve(
      { fetch: app.fetch, port: preferredPort, hostname: "127.0.0.1" },
      (info) => {
        resolve({
          url: `http://127.0.0.1:${info.port}`,
          close: () =>
            new Promise<void>((res, rej) =>
              server.close((e) => (e ? rej(e) : res())),
            ),
          sessions: sessions.map((s) => s.handle),
        });
      },
    );
  });
}

/** The review API and pipeline handle for one PR/MR. */
function createSession(host: Host, reviewOptions: ReviewOptions) {
  const app = new Hono();

  let state: ReviewApiResponse = { status: "building", step: "fetching" };
  let diffText = "";

  // Drafts, viewed hunks and what Claude found, on disk per PR/MR.
  const stateDir = reviewOptions.stateDir ?? defaultStateDir();
  // What Claude found in earlier runs; loaded once the PR/MR is known.
  let memory: Memory = emptyMemory();
  let memoryKey: string | null = null;
  let remembering: Promise<void> = Promise.resolve();
  /** Change the memory and save it; writes are chained so they land in order. */
  const remember = (update: (m: Memory) => void) => {
    if (!memoryKey) return;
    update(memory);
    const key = memoryKey;
    remembering = remembering.then(() => saveMemory(stateDir, key, memory)).catch((err) => {
      console.error(`saving review memory failed: ${(err as Error).message}`);
    });
  };
  // URL of the review posted from this session, once there is one.
  let submitted: string | null = null;

  // Cache the architect review in memory (a promise, so concurrent clicks dedupe);
  // `?force=1` clears it and reruns.
  let architectPromise: Promise<ArchitectReview> | null = null;
  // The settled review, kept so a refresh can re-anchor its findings in place.
  let architectResult: ArchitectReview | null = null;
  // Where the architect review and the AC check stand, for the merge verdict.
  // The architect's result is read from `architectResult`, which a refresh re-anchors.
  let architectStatus: CheckState<ArchitectReview>["status"] = "off";
  let acState: CheckState<AcCheck | null> = { status: "off" };
  // Bumped per launch, so a run that was superseded (forced rerun) can't overwrite the newer one.
  let architectRun = 0;
  let acRun = 0;
  // Findings the reviewer dismissed in the UI (indexes into the architect's findings).
  let dismissed: number[] = [];
  let refreshing: Promise<RefreshResponse> | null = null;
  let switching: Promise<ReviewPayload> | null = null;
  // While showing only what's new since your last review, the whole diff is
  // parked here, so switching back and refreshing work on the full review.
  let fullView: { files: DiffFile[]; grouping: Grouping } | null = null;
  // The PR/MR diff as of your last review — it never changes, so fetch it once.
  let reviewedFiles: Promise<DiffFile[]> | null = null;

  /** Cut a whole-diff payload down to the hunks new since your last review, parking the rest. */
  async function sinceLastReview<T extends ReviewPayload>(full: T): Promise<T> {
    if (!full.lastReview || !host.diffAt) throw new Error("No earlier review of yours to compare with.");
    reviewedFiles ??= host
      .diffAt(full.meta.baseRef, full.lastReview.sha)
      .then((text) => parseUnifiedDiff(text).files)
      .catch((err) => {
        reviewedFiles = null; // let the next switch retry
        throw err;
      });
    const files = newHunks(await reviewedFiles, full.files);
    fullView = { files: full.files, grouping: full.grouping };
    return { ...full, files, grouping: keepHunks(full.grouping, files), diffScope: "since-last-review" };
  }

  // The local checkout, when it's the reviewed repo: lets the architect compare
  // the change with the project's conventions, and both the architect and the
  // AC check look up code outside the diff. Looked up once.
  let repoRoot: Promise<string | null> | null = null;

  /**
   * Run the architect review. `fromMemory` builds on the last run's review:
   * as is for the same diff, plus a follow-up on only the new hunks otherwise.
   */
  const launchArchitect = (dt: string, files: DiffFile[], fromMemory = true) => {
    repoRoot ??= reviewedRepoRoot(files).catch(() => null);
    const run = ++architectRun;
    architectStatus = "running";
    const recalled = fromMemory ? recallArchitect(memory, dt, files) : null;
    architectPromise = repoRoot
      .then(async (root) => {
        if (!recalled) return architectReview(dt, files, reviewOptions.model, root ?? undefined);
        if (recalled.delta.length === 0) return recalled.review;
        const open = recalled.review.findings.filter((f) => !f.stale);
        const next = await architectReview(
          renderDiff(recalled.delta),
          files,
          reviewOptions.model,
          root ?? undefined,
          runCommand,
          open,
        );
        return mergeFollowUp(recalled.review, next);
      })
      .then((review) => {
        if (run === architectRun) {
          architectResult = review;
          architectStatus = "done";
          remember((m) => {
            m.architect = { diff: rememberDiff(m, dt), review };
          });
        }
        return review;
      })
      .catch((err) => {
        if (run === architectRun) {
          architectPromise = null; // don't cache failures — let the next click retry
          architectStatus = "failed";
        }
        throw err;
      });
    return architectPromise;
  };

  // Same caching as the architect review; null = no ticket found.
  let acPromise: Promise<AcCheck | null> | null = null;
  // `fromMemory`: reuse the last run's check for the same diff, build on it otherwise.
  const launchAcCheck = (fromMemory = true) => {
    if (state.status !== "ready") throw new Error("Review not ready yet");
    const { meta, files } = state;
    const dt = diffText;
    repoRoot ??= reviewedRepoRoot(files).catch(() => null);
    const run = ++acRun;
    acState = { status: "running" };
    const recalled = fromMemory ? recallAcCheck(memory, dt) : null;
    acPromise = repoRoot
      .then((root) =>
        recalled?.same
          ? recalled.check
          : acCheck(meta, dt, files, reviewOptions.model, root ?? undefined, runCommand, recalled?.check ?? undefined),
      )
      .then((check) => {
        if (run === acRun) {
          acState = { status: "done", result: check };
          remember((m) => {
            m.acCheck = { diff: rememberDiff(m, dt), check };
          });
        }
        return check;
      })
      .catch((err) => {
        if (run === acRun) {
          acPromise = null;
          acState = { status: "failed" };
        }
        throw err;
      });
    return acPromise;
  };

  // The phone test: one run per platform at a time, screenshots in a temp folder each.
  type PhoneState = {
    status: PhoneRun["status"];
    phase?: string;
    result?: PhoneTest;
    error?: string;
    /** The commit the finished run tested. */
    headSha?: string;
  };
  const phone: Record<Platform, PhoneState> = { android: { status: "idle" }, ios: { status: "idle" } };
  const phoneRun: Record<Platform, number> = { android: 0, ios: 0 };
  let phoneDir: Promise<string> | null = null;
  const runDirOf = async (platform: Platform) => {
    phoneDir ??= mkdtemp(join(tmpdir(), "reviewer-phone-"));
    return join(await phoneDir, platform);
  };

  const launchPhoneTest = async (platform: Platform) => {
    if (state.status !== "ready") throw new Error("Review not ready yet");
    const { meta, files } = state;
    const run = ++phoneRun[platform];
    phone[platform] = { status: "running", phase: "Starting" };
    repoRoot ??= reviewedRepoRoot(files).catch(() => null);
    const root = await repoRoot;
    if (!root) {
      phone[platform] = { status: "idle" };
      throw new Error("Start reviewer inside a checkout of this repo to test it on a phone.");
    }
    const runDir = await runDirOf(platform);
    await prepareRunDir(runDir);
    const current = () => run === phoneRun[platform];
    phoneTest({
      platform,
      meta,
      diffText,
      repoRoot: root,
      runDir,
      ticket: acState.status === "done" ? acState.result?.ticket ?? null : undefined,
      model: reviewOptions.model,
      onPhase: (p) => {
        if (current() && phone[platform].status === "running") phone[platform] = { status: "running", phase: p };
      },
    }).then(
      (result) => {
        if (!current()) return;
        phone[platform] = { status: "done", result, headSha: meta.headSha };
        remember((m) => {
          m.phone = { ...m.phone, [platform]: { headSha: meta.headSha, result } };
        });
      },
      (err: Error) => {
        if (current()) phone[platform] = { status: "failed", error: err.message };
      },
    );
  };

  const phoneResponse = async (): Promise<PhoneTestResponse> => {
    const files = state.status === "ready" ? state.files : [];
    repoRoot ??= reviewedRepoRoot(files).catch(() => null);
    const root = state.status === "ready" ? await repoRoot : null;
    const apps = root ? appPlatforms(root) : [];
    const runs = await Promise.all(
      PLATFORMS.filter((p) => apps.includes(p) || phone[p].status !== "idle").map(async (platform): Promise<PhoneRun> => {
        const p = phone[platform];
        const runDir = phoneDir ? await runDirOf(platform) : null;
        const claudeSays = p.status === "running" && runDir ? await readStatus(runDir) : undefined;
        return {
          platform,
          status: p.status,
          run: phoneRun[platform],
          ...(p.status === "running" ? { phase: claudeSays ?? p.phase } : {}),
          shots: runDir ? await listShots(runDir) : [],
          ...(p.result ? { result: p.result } : {}),
          ...(p.headSha ? { headSha: p.headSha } : {}),
          ...(p.error ? { error: p.error } : {}),
        };
      }),
    );
    return { runs };
  };

  /** The merge verdict as of now; null until the review is ready, or for a merged/closed PR/MR. */
  const verdict = (): MergeVerdict | null => {
    if (state.status !== "ready") return null;
    return mergeVerdict({
      meta: state.meta,
      existingComments: state.existingComments,
      architect:
        architectStatus === "done" ? { status: "done", result: architectResult! } : { status: architectStatus },
      acCheck: acState,
      dismissed,
    });
  };

  // The rev the pending grouping was computed against; a refresh past it makes
  // the grouping stale.
  let groupingRev = 0;

  /**
   * Re-fetch the diff and carry the current review onto it: groups, existing
   * comments and architect findings all move to their new positions instead of
   * being recomputed. No Claude call.
   */
  async function doRefresh(prev: ReadyState): Promise<RefreshResponse> {
    // Showing only what's new since your last review: refresh the whole review,
    // then cut it down again.
    const since = prev.diffScope === "since-last-review" && fullView !== null;
    if (since) prev = { ...prev, ...fullView, diffScope: "full" };
    const refreshed = await refreshDiff(host, prev.meta);
    const diff = parseUnifiedDiff(refreshed.diffText);
    const lineMap = buildLineMap(prev.files, diff.files);
    const freshTitle = refreshed.source === "local" ? "Local changes" : "New commits";
    const carried = carryGrouping(prev.grouping, prev.files, diff.files, freshTitle);
    // The remote path refetches comments; the local one re-anchors what we have.
    const existing = refreshed.comments
      ? { comments: refreshed.comments, detached: 0 }
      : remapExisting(prev.existingComments, lineMap);

    let findingsStale = 0;
    if (architectResult) {
      const remapped = remapFindings(architectResult.findings, lineMap, diff.files);
      findingsStale = remapped.stale;
      architectResult = { ...architectResult, findings: remapped.findings };
      architectPromise = Promise.resolve(architectResult);
    }

    const summary: RefreshSummary = {
      source: refreshed.source,
      ahead: refreshed.ahead,
      hunksUnchanged: carried.hunksUnchanged,
      hunksChanged: carried.hunksChanged,
      hunksNew: carried.hunksNew,
      findingsStale,
      existingDetached: existing.detached,
    };

    const { status: _status, groupingPending: _wasPending, ...rest } = prev;
    // The remote path brings the PR/MR as the host sees it now: new CI results, conflicts.
    if (refreshed.meta) rest.meta = refreshed.meta;
    // A grouping that landed mid-refresh was dropped, but it cleared the pending
    // marker on the live state — honour that rather than the snapshot we started
    // from, or the spinner would never go away.
    const pending = state.status === "ready" ? state.groupingPending : prev.groupingPending;
    let payload: ReviewPayload = {
      ...rest,
      ...(pending ? { groupingPending: true } : {}),
      files: diff.files,
      grouping: carried.grouping,
      existingComments: existing.comments,
      rev: prev.rev + 1,
      refresh: summary,
    };
    if (since) payload = await sinceLastReview(payload);

    diffText = refreshed.diffText;
    state = { status: "ready", ...payload };
    return { payload, lineMap, summary };
  }

  /**
   * Switch between the whole PR/MR and only the hunks that are new since your
   * last review. Same diff, same hunk ids — groups just narrow down, and
   * switching back restores them as they were. No Claude call.
   */
  async function doSwitchScope(prev: ReadyState, scope: ScopeBody["scope"]): Promise<ReviewPayload> {
    const { status: _status, ...rest } = prev;
    if (scope === prev.diffScope) return rest;
    let payload: ReviewPayload;
    if (scope === "full") {
      payload = { ...rest, ...(fullView ?? {}), diffScope: "full" };
      fullView = null;
    } else {
      payload = await sinceLastReview(rest);
    }
    payload = { ...payload, rev: prev.rev + 1 };
    state = { status: "ready", ...payload };
    return payload;
  }

  app.get("/review", (c) => c.json(state));

  // Drafts and viewed hunks. Writes are chained so two quick saves can't land out of order.
  let saving: Promise<void> = Promise.resolve();
  const keyOf = () => (state.status === "ready" ? reviewKey(state.meta) : null);
  const persist = (key: string, review: SavedReview) => {
    saving = saving.then(() => saveReview(stateDir, key, review)).catch((err) => {
      console.error(`saving review state failed: ${(err as Error).message}`);
    });
    return saving;
  };

  app.get("/state", async (c) => {
    const key = keyOf();
    if (!key) return c.json({ error: "Review not ready yet" }, 409);
    return c.json(await loadReview(stateDir, key));
  });

  app.put("/state", async (c) => {
    const key = keyOf();
    if (!key) return c.json({ error: "Review not ready yet" }, 409);
    await persist(key, parseSaved(await c.req.json()));
    return c.json({ ok: true });
  });

  // Unchanged lines around hunks. Cached per rev: a refresh may change the file.
  let fileCache = { rev: -1, files: new Map<string, Promise<string[]>>() };
  app.get("/file", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    if (!host.fileAt) return c.json({ error: "Not supported for this host" }, 501);
    const path = c.req.query("path") ?? "";
    // Only files in the diff — the local host reads from disk.
    const file = (fullView?.files ?? state.files).find((f) => f.path === path);
    if (!file || file.binary || file.status === "deleted") {
      return c.json({ error: "No such file in the diff" }, 404);
    }
    if (fileCache.rev !== state.rev) fileCache = { rev: state.rev, files: new Map() };
    const cache = fileCache.files;
    let lines = cache.get(path);
    if (!lines) {
      lines = host.fileAt(path, state.meta.headSha).then(splitLines);
      lines.catch(() => cache.delete(path)); // let the next click retry
      cache.set(path, lines);
    }
    try {
      const body: FileContext = {
        lines: await lines,
        hunks: file.hunks.map(({ oldStart, oldLines, newStart, newLines }) => ({
          oldStart, oldLines, newStart, newLines,
        })),
      };
      return c.json(body);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/scope", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    // A grouping landing after the switch would be dropped as stale.
    if (state.groupingPending) return c.json({ error: "Wait until grouping finishes" }, 409);
    if (refreshing) return c.json({ error: "A refresh is running" }, 409);
    const body = (await c.req.json()) as Partial<ScopeBody>;
    if (body.scope !== "full" && body.scope !== "since-last-review") {
      return c.json({ error: "scope must be full or since-last-review" }, 400);
    }
    switching ??= doSwitchScope(state, body.scope).finally(() => {
      switching = null;
    });
    try {
      return c.json({ payload: await switching });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/review", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    const body = (await c.req.json()) as SubmitBody;
    if (!Array.isArray(body.comments)) {
      return c.json({ error: "comments must be an array" }, 400);
    }
    try {
      const action = body.action ?? "comment";
      const result = await host.postReview(body.comments, body.summary ?? "", action);
      submitted = result.url;
      // The drafts are on the host now; keep what you viewed for the next round.
      const key = keyOf();
      if (key) {
        const saved = await loadReview(stateDir, key);
        await persist(key, { ...saved, comments: [], summary: "" });
      }
      return c.json(result);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  // Description images, fetched with the host CLI's credentials so private
  // attachments load. Anything the host doesn't serve is a plain redirect.
  app.get("/image", async (c) => {
    const url = c.req.query("url") ?? "";
    if (!/^https?:\/\//.test(url)) return c.json({ error: "url must be http(s)" }, 400);
    try {
      const img = await host.fetchImage?.(url);
      if (!img) return c.redirect(url);
      const ext = "." + (new URL(url).pathname.split(".").pop() ?? "").toLowerCase();
      const type =
        img.type && img.type !== "application/octet-stream"
          ? img.type
          : (MIME[ext] ?? "application/octet-stream");
      return c.newResponse(new Uint8Array(img.body), 200, {
        "Content-Type": type,
        "Cache-Control": "private, max-age=3600",
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/react", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    if (!host.toggleReaction) return c.json({ error: "Reactions not supported" }, 501);
    const body = (await c.req.json()) as Partial<ReactBody>;
    if (typeof body.commentId !== "string" || typeof body.content !== "string") {
      return c.json({ error: "commentId and content are required" }, 400);
    }
    try {
      const reactions = await host.toggleReaction(body.commentId, body.content, !!body.remove);
      return c.json({ reactions });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/ask", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    const body = (await c.req.json()) as Partial<AskInput>;
    if (typeof body.question !== "string" || !body.question.trim()) {
      return c.json({ error: "question is required" }, 400);
    }
    try {
      const answer = await askClaude({
        path: body.path ?? "",
        line: typeof body.line === "number" ? body.line : 0,
        code: body.code ?? "",
        question: body.question,
      });
      return c.json({ answer });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/architect-review", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    const force = c.req.query("force") === "1";
    // A rerun numbers its findings anew, so earlier dismissals no longer match.
    if (force) dismissed = [];
    const promise =
      force || !architectPromise ? launchArchitect(diffText, state.files, !force) : architectPromise;
    try {
      const result = await promise;
      return c.json(result);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post("/ac-check", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    const force = c.req.query("force") === "1";
    try {
      const result = await (force || !acPromise ? launchAcCheck(!force) : acPromise);
      return c.json({ check: result });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.get("/phone-test", async (c) => c.json(await phoneResponse()));

  app.post("/phone-test", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    const platform = c.req.query("platform") as Platform;
    if (!PLATFORMS.includes(platform)) return c.json({ error: "platform must be android or ios" }, 400);
    if (phone[platform].status !== "running") {
      try {
        await launchPhoneTest(platform);
      } catch (err) {
        return c.json({ error: (err as Error).message }, 409);
      }
    }
    return c.json(await phoneResponse());
  });

  app.get("/phone-test/:platform/shot/:name", async (c) => {
    const platform = c.req.param("platform") as Platform;
    const name = c.req.param("name");
    if (!PLATFORMS.includes(platform) || !SHOT_NAME.test(name) || !phoneDir) return c.notFound();
    const body = await readFile(join(shotsDir(await runDirOf(platform)), name)).catch(() => null);
    if (!body) return c.notFound();
    return c.newResponse(new Uint8Array(body), 200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
  });

  app.post("/verdict", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    // The body is optional: without one, the verdict uses the dismissals sent last.
    const body = (await c.req.json().catch(() => ({}))) as VerdictBody | null;
    if (Array.isArray(body?.dismissed)) dismissed = body.dismissed.filter(Number.isInteger);
    const res: VerdictResponse = { verdict: verdict() };
    return c.json(res);
  });

  app.post("/refresh", async (c) => {
    if (state.status !== "ready") return c.json({ error: "Review not ready yet" }, 409);
    if (switching) return c.json({ error: "Switching the diff" }, 409);
    // Concurrent clicks share one run — refreshing twice would fight over `state`.
    refreshing ??= doRefresh(state).finally(() => {
      refreshing = null;
    });
    try {
      return c.json(await refreshing);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  const handle: SessionHandle = {
    setProgress: (update) => {
      if (state.status === "error") return;
      state = { status: "building", ...update };
    },
    setPayload: (payload, dt) => {
      diffText = dt;
      state = { status: "ready", rev: 0, ...payload };
      groupingRev = 0;
    },
    setGrouping: (grouping, keep = false) => {
      if (state.status !== "ready") return;
      const result = applyGrouping(state, grouping, groupingRev, refreshing !== null);
      if (result.dropped) {
        console.error("grouping discarded: diff refreshed meanwhile");
      } else if (keep) {
        remember((m) => {
          m.grouping = { diff: rememberDiff(m, diffText), grouping };
        });
      }
      state = result.state;
    },
    setError: (message) => {
      state = { status: "error", message };
    },
    loadMemory: async (meta) => {
      memoryKey = reviewKey(meta);
      memory = await loadMemory(stateDir, memoryKey);
      // Screenshots stay next to the memory, so the next run still shows them.
      phoneDir = Promise.resolve(phoneDirOf(stateDir, memoryKey));
      for (const platform of PLATFORMS) {
        const saved = memory.phone?.[platform];
        if (saved) phone[platform] = { status: "done", result: saved.result, headSha: saved.headSha };
      }
      return memory;
    },
    startArchitect: (dt, files) => {
      diffText = dt;
      return settled(architectPromise ?? launchArchitect(dt, files));
    },
    // Errors surface when the UI asks for the result.
    startAcCheck: () => settled(acPromise ?? launchAcCheck()),
  };

  return { app, handle, state: () => state, submitted: () => submitted, verdict };
}

/** Resolves once `p` settles, either way. */
function settled(p: Promise<unknown>): Promise<void> {
  return p.then(
    () => {},
    () => {},
  );
}

/** File text → lines, without the empty one after a trailing newline. */
export function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

async function serveAsset(
  root: string,
  urlPath: string,
): Promise<{ body: Buffer; type: string } | null> {
  // SPA: serve real files; fall back to index.html for app routes.
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "");
  const safe = normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const full = join(root, safe);
  if (!full.startsWith(root)) return null; // path traversal guard

  const ext = "." + (safe.split(".").pop() ?? "");
  try {
    const body = await readFile(full);
    return { body, type: MIME[ext] ?? "application/octet-stream" };
  } catch {
    if (safe === "index.html") return null;
    const body = await readFile(join(root, "index.html")).catch(() => null);
    return body ? { body, type: MIME[".html"]! } : null;
  }
}
