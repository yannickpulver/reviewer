import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Code2, Loader2, RotateCw, Smartphone } from "lucide-react";
import type { AcCheck, AcCriterion, PhoneRun, PhoneStep, Platform } from "@/types";
import { useApi } from "@/api";
import { Button } from "@/components/ui/button";
import { acKey, stepsByCriterion, type DeviceStep } from "@/lib/acceptance";
import { cn } from "@/lib/utils";
import { InlineCode } from "./InlineCode";
import { Lightbox, PHONE_NAMES, PHONE_STATUS, shotTitle, type usePhoneTest } from "./PhoneTest";
import { AC_ORDER, AC_STATUS, IssueLink, StatusBar, ticketVisible, type AcState } from "./TicketCheck";

/** Problems start open, the rest stays one line until clicked. */
const OPEN_BY_DEFAULT = new Set(["missing", "partial"]);

interface Props {
  ticket: AcState;
  onRunTicket: (force?: boolean) => void;
  phone: ReturnType<typeof usePhoneTest>;
  onJump: (path: string, line: number) => void;
  /** The PR/MR head, to flag runs that tested an older commit. */
  headSha: string;
}

/** Which run's screenshots the lightbox walks through, and where it starts. */
type Open = { platform: Platform; index: number } | null;

/**
 * The ticket's acceptance criteria, each with its proof: the line in the diff
 * and the screenshots of the phone test that checked it. The phone test is
 * started from here and only delivers evidence; steps that check no criterion
 * are listed at the end.
 */
export function Acceptance({ ticket, onRunTicket, phone, onJump, headSha }: Props) {
  const api = useApi();
  const runs = phone.state?.runs ?? [];
  const showTicket = ticketVisible(ticket);
  const [lightbox, setLightbox] = useState<Open>(null);
  if (!showTicket && runs.length === 0) return null;

  const check = ticket.status === "done" ? ticket.check : null;
  const criteria = check ? AC_ORDER.flatMap((s) => check.criteria.filter((c) => c.status === s)) : [];
  const { byId, other } = stepsByCriterion(runs, criteria.map((c) => c.id));
  const live = runs.filter((r) => r.status === "running" || r.status === "failed");
  const started = runs.some((r) => r.status !== "idle");
  const url = (platform: Platform, shot: string) =>
    api.phoneShotUrl(platform, shot, runs.find((r) => r.platform === platform)?.run ?? 0);
  const openRun = lightbox && runs.find((r) => r.platform === lightbox.platform);

  return (
    <section className="rounded-lg border">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-2.5">
        <h3 className="text-sm font-semibold">{showTicket ? "Acceptance" : "Phone test"}</h3>
        <div className="ml-auto flex items-center gap-1.5">
          {runs
            .filter((r) => r.status !== "idle")
            .map((r) => (
              <RunChip key={r.platform} run={r} older={!!r.headSha && r.headSha !== headSha} />
            ))}
          {runs.length > 0 && <DeviceMenu runs={runs} onStart={phone.start} />}
          {showTicket && ticket.status !== "loading" && (
            <Button variant="ghost" size="icon" title="Check the ticket again" className="size-6" onClick={() => onRunTicket(true)}>
              <RotateCw className="size-3.5" />
            </Button>
          )}
        </div>
      </header>

      {Object.entries(phone.startError).map(
        ([platform, message]) =>
          message && (
            <p key={platform} className="border-b px-4 py-2 text-xs text-red-600">
              {PHONE_NAMES[platform as Platform]}: {message}
            </p>
          ),
      )}

      {ticket.status === "loading" && (
        <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Checking the Jira ticket, takes about a minute…
        </p>
      )}
      {ticket.status === "error" && <p className="px-4 py-3 text-sm text-red-600">{ticket.message}</p>}
      {check && <Summary check={check} />}
      {criteria.length > 0 && (
        <ul className="divide-y border-t">
          {criteria.map((c, i) => (
            <Criterion
              key={`${check!.summary}-${i}`}
              criterion={c}
              steps={c.id ? (byId.get(acKey(c.id)) ?? []) : []}
              url={url}
              onShot={(s) => setLightbox({ platform: s.platform, index: s.shotIndex! })}
              onJump={onJump}
            />
          ))}
        </ul>
      )}

      {!started && !showTicket && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Claude builds the app, installs it on the running emulator, phone or simulator, clicks through the change and
          takes screenshots. Takes a few minutes.
        </p>
      )}

      {live.map((r) => (
        <LiveRun
          key={r.platform}
          run={r}
          url={url}
          onShot={(index) => setLightbox({ platform: r.platform, index })}
        />
      ))}

      {other.length > 0 && (
        <div className="space-y-2 border-t px-4 py-3">
          <p className="text-xs text-muted-foreground">{criteria.length > 0 ? "Also tested on the device" : "Tested on the device"}</p>
          <Shots steps={other} url={url} onShot={(s) => setLightbox({ platform: s.platform, index: s.shotIndex! })} />
        </div>
      )}

      {openRun && (
        <Lightbox
          steps={shotSteps(openRun)}
          index={lightbox!.index}
          url={(shot) => url(openRun.platform, shot)}
          onIndex={(index) => setLightbox({ platform: openRun.platform, index })}
          onClose={() => setLightbox(null)}
          showStatus={!!openRun.result}
        />
      )}
    </section>
  );
}

/** A run's steps with a screenshot, or its screenshots so far while it runs. */
function shotSteps(run: PhoneRun): PhoneStep[] {
  return run.result
    ? run.result.steps.filter((s) => s.shot)
    : run.shots.map((shot) => ({ title: shotTitle(shot), status: "ok", note: "", shot }));
}

function Summary({ check }: { check: AcCheck }) {
  return (
    <div className="space-y-2.5 px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <IssueLink url={check.ticket.url} issueKey={check.ticket.key} summary={check.ticket.summary} className="text-sm" />
        {check.ticket.parent && (
          <IssueLink
            url={check.ticket.parent.url}
            issueKey={check.ticket.parent.key}
            summary={check.ticket.parent.summary}
            prefix="Part of"
            className="text-xs text-muted-foreground"
          />
        )}
      </div>
      {check.criteria.length > 0 && <StatusBar criteria={check.criteria} />}
      <p className="text-sm font-medium leading-snug">
        <InlineCode text={check.summary} />
      </p>
      {check.scope && (
        <p className="line-clamp-2 text-xs text-muted-foreground" title={check.scope}>
          <InlineCode text={check.scope} />
        </p>
      )}
    </div>
  );
}

function Criterion({
  criterion: c,
  steps,
  url,
  onShot,
  onJump,
}: {
  criterion: AcCriterion;
  steps: DeviceStep[];
  url: (platform: Platform, shot: string) => string;
  onShot: (step: DeviceStep) => void;
  onJump: (path: string, line: number) => void;
}) {
  const [open, setOpen] = useState(OPEN_BY_DEFAULT.has(c.status));
  const { icon: Icon, text, label } = AC_STATUS[c.status];
  const jump = c.anchored && c.path && c.line !== undefined;
  const expandable = !!c.note || steps.length > 0;
  return (
    <li className="px-4 py-2">
      <button
        type="button"
        onClick={expandable ? () => setOpen(!open) : undefined}
        className={cn("flex w-full items-start gap-2.5 text-left text-sm", !expandable && "cursor-default")}
      >
        <Icon className={cn("mt-0.5 size-4 shrink-0", text)} aria-label={label} />
        <span className={cn("min-w-0 flex-1", !open && "line-clamp-2")}>
          {c.id && (
            <span className="mr-1.5 rounded bg-muted px-1 py-px font-mono text-[11px] text-muted-foreground">{c.id}</span>
          )}
          {c.text}
        </span>
        {expandable &&
          (open ? (
            <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          ))}
      </button>
      <div className="space-y-2 pl-[1.625rem]">
        {open && c.note && (
          <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
            <InlineCode text={c.note} />
          </p>
        )}
        {open && steps.some((s) => s.shot) && (
          <Shots steps={steps.filter((s) => s.shot)} url={url} onShot={onShot} />
        )}
        {(jump || steps.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {jump && (
              <button
                type="button"
                onClick={() => onJump(c.path!, c.line!)}
                title={c.path}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Code2 className="size-3" />
                {c.path!.split("/").pop()}:{c.line}
              </button>
            )}
            {steps.map((s, i) => {
              const { icon: StepIcon, text: tone } = PHONE_STATUS[s.status];
              return (
                <span
                  key={i}
                  title={s.note || s.title}
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground"
                >
                  <StepIcon className={cn("size-3", tone)} />
                  {PHONE_NAMES[s.platform]}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </li>
  );
}

/** Screenshot thumbnails with their step title; a flagged step gets a ring. */
function Shots({
  steps,
  url,
  onShot,
}: {
  steps: DeviceStep[];
  url: (platform: Platform, shot: string) => string;
  onShot: (step: DeviceStep) => void;
}) {
  const withShot = steps.filter((s) => s.shot);
  const without = steps.filter((s) => !s.shot);
  return (
    <div className="space-y-1.5">
      {withShot.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
          {withShot.map((s) => {
            const { icon: StepIcon, text: tone } = PHONE_STATUS[s.status];
            return (
              <button
                key={`${s.platform}-${s.shot}`}
                type="button"
                onClick={() => onShot(s)}
                title={s.note || s.title}
                className="group space-y-1 text-left"
              >
                <img
                  src={url(s.platform, s.shot!)}
                  alt={s.title}
                  loading="lazy"
                  className={cn(
                    "aspect-[9/19] w-full rounded-md border object-cover object-top transition-opacity group-hover:opacity-80",
                    s.status === "issue" && "ring-2 ring-red-500 ring-offset-1",
                    s.status === "blocked" && "ring-2 ring-amber-500 ring-offset-1",
                  )}
                />
                <span className="flex items-start gap-1 text-[11px] leading-tight">
                  <StepIcon className={cn("mt-px size-3 shrink-0", tone)} />
                  <span className="line-clamp-2">{s.title}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {without.map((s, i) => {
        const { icon: StepIcon, text: tone } = PHONE_STATUS[s.status];
        return (
          <p key={i} className="flex items-start gap-1.5 text-xs">
            <StepIcon className={cn("mt-px size-3.5 shrink-0", tone)} />
            <span>
              <span className="font-medium">{s.title}</span>
              {s.note && (
                <span className="text-muted-foreground">
                  {" "}
                  · <InlineCode text={s.note} />
                </span>
              )}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/** A run in progress (its screenshots so far) or one that failed. */
function LiveRun({
  run,
  url,
  onShot,
}: {
  run: PhoneRun;
  url: (platform: Platform, shot: string) => string;
  onShot: (index: number) => void;
}) {
  return (
    <div className="space-y-2 border-t px-4 py-3">
      {run.status === "failed" ? (
        <p className="text-sm text-red-600">
          {PHONE_NAMES[run.platform]}: {run.error}
        </p>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span className="truncate">
            {PHONE_NAMES[run.platform]}: {run.phase ?? "Running"}…
          </span>
        </p>
      )}
      {run.shots.length > 0 && (
        <div className="flex gap-2 overflow-x-auto">
          {run.shots.map((shot, i) => (
            <button key={shot} type="button" onClick={() => onShot(i)} title={shotTitle(shot)} className="w-14 shrink-0">
              <img
                src={url(run.platform, shot)}
                alt={shotTitle(shot)}
                className="aspect-[9/19] w-full rounded border object-cover object-top"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Android ✓ 6 steps" while or after a run, in the card's header. */
function RunChip({ run, older }: { run: PhoneRun; older: boolean }) {
  const issues = run.result?.steps.filter((s) => s.status !== "ok").length ?? 0;
  const label =
    run.status === "running"
      ? `${run.shots.length} screen${run.shots.length === 1 ? "" : "s"}`
      : run.status === "failed"
        ? "failed"
        : issues > 0
          ? `${issues} issue${issues === 1 ? "" : "s"}`
          : `${run.result?.steps.length ?? 0} steps`;
  const Icon = run.status === "running" ? Loader2 : issues > 0 || run.status === "failed" ? PHONE_STATUS.issue.icon : PHONE_STATUS.ok.icon;
  const tone =
    run.status === "running" ? "text-muted-foreground" : issues > 0 || run.status === "failed" ? "text-red-600" : "text-emerald-600";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
      title={
        older
          ? `Tested on ${run.headSha!.slice(0, 7)}, before the latest commits. ${run.result?.summary ?? ""}`.trim()
          : (run.result?.summary ?? run.phase ?? run.error)
      }
    >
      <Icon className={cn("size-3", tone, run.status === "running" && "animate-spin")} />
      {PHONE_NAMES[run.platform]}
      <span className="text-muted-foreground">
        {label}
        {older && " · older commit"}
      </span>
    </span>
  );
}

/** "Test on device ▾": one entry per platform the checkout has an app for. */
function DeviceMenu({ runs, onStart }: { runs: PhoneRun[]; onStart: (p: Platform) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => setOpen(!open)}>
        <Smartphone className="size-3.5" /> Test on device <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-52 rounded-md border bg-background p-1 text-sm shadow-lg">
          {runs.map((r) => (
            <button
              key={r.platform}
              type="button"
              disabled={r.status === "running"}
              onClick={() => {
                onStart(r.platform);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
            >
              <Smartphone className="size-3.5 text-muted-foreground" />
              {r.platform === "ios" ? "iOS simulator" : "Android device"}
              <span className="ml-auto text-xs text-muted-foreground">
                {r.status === "running" ? "running" : r.status === "idle" ? "" : "again"}
              </span>
            </button>
          ))}
          <p className="px-2 pb-1 pt-1.5 text-[11px] leading-snug text-muted-foreground">
            Claude builds the app, clicks through the ACs and takes screenshots. A few minutes.
          </p>
        </div>
      )}
    </div>
  );
}
