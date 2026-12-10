import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Loader2, RotateCw, Smartphone, X, XCircle } from "lucide-react";
import type { PhoneRun, PhoneStep, PhoneStepStatus, PhoneTestResponse, Platform } from "@/types";
import { useApi } from "@/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { InlineCode } from "./InlineCode";

const STATUS: Record<PhoneStepStatus, { icon: typeof CheckCircle2; text: string }> = {
  ok: { icon: CheckCircle2, text: "text-emerald-600" },
  issue: { icon: XCircle, text: "text-red-600" },
  blocked: { icon: AlertCircle, text: "text-amber-600" },
};

/** The phone tests of this review, polled while one runs. Null until the first answer. */
export function usePhoneTest() {
  const api = useApi();
  const [state, setState] = useState<PhoneTestResponse | null>(null);
  const [startError, setStartError] = useState<Partial<Record<Platform, string>>>({});
  const running = state?.runs.some((r) => r.status === "running") ?? false;
  const runKey = state?.runs.map((r) => r.run).join() ?? "";

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await api.getPhoneTest();
        if (cancelled) return;
        setState(next);
        if (next.runs.some((r) => r.status === "running")) timer = window.setTimeout(poll, 2000);
      } catch {
        if (!cancelled) timer = window.setTimeout(poll, 5000);
      }
    };
    if (!state || running) poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Re-arm the poll whenever a run starts.
  }, [api, running, runKey]);

  const start = useCallback(
    async (platform: Platform) => {
      setStartError((e) => ({ ...e, [platform]: undefined }));
      try {
        setState(await api.startPhoneTest(platform));
      } catch (e) {
        setStartError((prev) => ({ ...prev, [platform]: (e as Error).message }));
      }
    },
    [api],
  );

  return { state, start, startError };
}

const NAMES: Record<Platform, string> = { android: "Android", ios: "iOS" };

interface Props {
  runs: PhoneRun[];
  startError: Partial<Record<Platform, string>>;
  onStart: (platform: Platform) => void;
}

/** Claude clicks through the PR on an Android device or iOS simulator; its screenshots, with what each shows. */
export function PhoneTestPanel({ runs, startError, onStart }: Props) {
  // Platforms not started yet are a row of buttons on top, the runs below.
  const waiting = runs.filter((r) => r.status === "idle");
  const started = runs.filter((r) => r.status !== "idle");
  const runOf = (r: PhoneRun) => (
    <PlatformRun key={r.platform} run={r} startError={startError[r.platform]} onStart={() => onStart(r.platform)} />
  );
  return (
    <section className="rounded-lg border">
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <Smartphone className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Phone test</h3>
      </header>
      {started.length === 0 && (
        <p className="px-4 pt-3 text-xs text-muted-foreground">
          Claude builds the app, installs it on the running emulator, phone or simulator, clicks through the change and
          takes screenshots. Takes a few minutes.
        </p>
      )}
      {waiting.length > 0 && <div className="flex flex-wrap gap-2 px-4 py-3">{waiting.map(runOf)}</div>}
      {started.length > 0 && <div className={cn("divide-y", waiting.length > 0 && "border-t")}>{started.map(runOf)}</div>}
    </section>
  );
}

function PlatformRun({ run, startError, onStart }: { run: PhoneRun; startError?: string; onStart: () => void }) {
  const api = useApi();
  const [open, setOpen] = useState<number | null>(null);
  const name = NAMES[run.platform];

  if (run.status === "idle") {
    return (
      <div className="space-y-1">
        <Button variant="outline" size="sm" className="gap-2" onClick={onStart}>
          <Smartphone className="size-4" /> Test on {name}
        </Button>
        {startError && <p className="text-xs text-red-600">{startError}</p>}
      </div>
    );
  }

  // While running, the screenshots so far; once done, the steps with their notes.
  const steps: PhoneStep[] =
    run.result?.steps ?? run.shots.map((shot) => ({ title: shotTitle(shot), status: "ok", note: "", shot }));
  const withShot = steps.filter((s) => s.shot);
  const without = steps.filter((s) => !s.shot);
  const url = (shot: string) => api.phoneShotUrl(run.platform, shot, run.run);

  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-medium">{name}</h4>
        {run.result && <span className="truncate text-xs text-muted-foreground">{run.result.device}</span>}
        {run.status !== "running" && (
          <Button variant="ghost" size="icon" title="Test again" className="ml-auto size-6" onClick={onStart}>
            <RotateCw className="size-3.5" />
          </Button>
        )}
      </div>
      {startError && <p className="text-sm text-red-600">{startError}</p>}
      {run.status === "running" && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span className="truncate">{run.phase ?? "Running"}…</span>
        </p>
      )}
      {run.status === "failed" && <p className="text-sm text-red-600">{run.error}</p>}
      {run.result && (
        <p className="text-sm font-medium leading-snug">
          <InlineCode text={run.result.summary} />
        </p>
      )}

      {withShot.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {withShot.map((s, i) => {
            const Icon = STATUS[s.status].icon;
            return (
              <button
                key={s.shot}
                type="button"
                onClick={() => setOpen(i)}
                className="group space-y-1 text-left"
                title={s.note || s.title}
              >
                <img
                  src={url(s.shot!)}
                  alt={s.title}
                  loading="lazy"
                  className={cn(
                    "aspect-[9/19] w-full rounded-md border object-cover object-top transition-opacity group-hover:opacity-80",
                    run.result && s.status !== "ok" && "ring-2 ring-offset-1",
                    s.status === "issue" && run.result && "ring-red-500",
                    s.status === "blocked" && run.result && "ring-amber-500",
                  )}
                />
                <span className="flex items-start gap-1 text-[11px] leading-tight">
                  {run.result && <Icon className={cn("mt-px size-3 shrink-0", STATUS[s.status].text)} />}
                  <span className="line-clamp-2">
                    {s.ac && <span className="font-medium">{s.ac} · </span>}
                    {s.title}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {without.length > 0 && (
        <ul className="space-y-1.5">
          {without.map((s, i) => {
            const Icon = STATUS[s.status].icon;
            return (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <Icon className={cn("mt-px size-3.5 shrink-0", STATUS[s.status].text)} />
                <span>
                  <span className="font-medium">{s.title}</span>
                  {s.note && (
                    <span className="text-muted-foreground">
                      {" "}
                      · <InlineCode text={s.note} />
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {open !== null && withShot[open] && (
        <Lightbox
          steps={withShot}
          index={open}
          url={url}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
          showStatus={!!run.result}
        />
      )}
    </div>
  );
}

function Lightbox({
  steps,
  index,
  url,
  onIndex,
  onClose,
  showStatus,
}: {
  steps: PhoneStep[];
  index: number;
  url: (shot: string) => string;
  onIndex: (i: number) => void;
  onClose: () => void;
  showStatus: boolean;
}) {
  const step = steps[index]!;
  const prev = index > 0 ? () => onIndex(index - 1) : undefined;
  const next = index < steps.length - 1 ? () => onIndex(index + 1) : undefined;

  useEffect(() => {
    // Capture phase, so the review's own shortcuts (r, m, /) stay quiet while this is open.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") prev?.();
      else if (e.key === "ArrowRight") next?.();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const Icon = STATUS[step.status].icon;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center gap-4 bg-black/80 p-6" onClick={onClose}>
      <NavButton onClick={prev} label="Previous">
        <ChevronLeft className="size-6" />
      </NavButton>
      <figure className="flex max-h-full min-w-0 items-start gap-6" onClick={(e) => e.stopPropagation()}>
        <img src={url(step.shot!)} alt={step.title} className="max-h-[calc(100vh-3rem)] rounded-lg object-contain" />
        <figcaption className="w-72 shrink-0 space-y-2 text-white">
          <p className="text-xs text-white/60">
            {index + 1} / {steps.length}
          </p>
          <p className="flex items-start gap-1.5 font-medium">
            {showStatus && <Icon className={cn("mt-1 size-4 shrink-0", STATUS[step.status].text)} />}
            <span>
              {step.ac && <span>{step.ac} · </span>}
              {step.title}
            </span>
          </p>
          {step.note && (
            <p className="text-sm text-white/80">
              <InlineCode text={step.note} />
            </p>
          )}
        </figcaption>
      </figure>
      <NavButton onClick={next} label="Next">
        <ChevronRight className="size-6" />
      </NavButton>
      <button
        type="button"
        onClick={onClose}
        title="Close (Esc)"
        className="absolute right-4 top-4 rounded p-1 text-white/70 hover:text-white"
      >
        <X className="size-5" />
      </button>
    </div>
  );
}

function NavButton({ onClick, label, children }: { onClick?: () => void; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      disabled={!onClick}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      className="shrink-0 rounded-full p-2 text-white/70 hover:bg-white/10 hover:text-white disabled:invisible"
    >
      {children}
    </button>
  );
}

/** "02-empty-list.png" → "empty list" */
function shotTitle(shot: string): string {
  return shot.replace(/^\d+-/, "").replace(/\.png$/, "").replace(/-/g, " ");
}
