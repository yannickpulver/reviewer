import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, X, XCircle } from "lucide-react";
import type { PhoneStep, PhoneStepStatus, PhoneTestResponse, Platform } from "@/types";
import { useApi } from "@/api";
import { cn } from "@/lib/utils";
import { InlineCode } from "./InlineCode";

export const PHONE_STATUS: Record<PhoneStepStatus, { icon: typeof CheckCircle2; text: string }> = {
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

export const PHONE_NAMES: Record<Platform, string> = { android: "Android", ios: "iOS" };

export function Lightbox({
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

  const Icon = PHONE_STATUS[step.status].icon;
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
            {showStatus && <Icon className={cn("mt-1 size-4 shrink-0", PHONE_STATUS[step.status].text)} />}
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
export function shotTitle(shot: string): string {
  return shot.replace(/^\d+-/, "").replace(/\.png$/, "").replace(/-/g, " ");
}
