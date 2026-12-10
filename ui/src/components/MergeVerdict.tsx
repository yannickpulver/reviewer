import { useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, XCircle } from "lucide-react";
import type { MergeLevel, MergeReason, MergeVerdict } from "@/types";
import { cn } from "@/lib/utils";
import { InlineCode } from "./InlineCode";

/** Look of each level; the queue column reuses `short` and `dot`. */
export const MERGE_LEVELS: Record<
  MergeLevel,
  { label: string; short: string; icon: typeof CheckCircle2; text: string; tint: string; dot: string }
> = {
  ready: {
    label: "Ready to merge",
    short: "Ready",
    icon: CheckCircle2,
    text: "text-emerald-600",
    tint: "border-emerald-500/30 bg-emerald-500/5",
    dot: "bg-emerald-500",
  },
  notes: {
    label: "Ready to merge, with notes",
    short: "Notes",
    icon: AlertCircle,
    text: "text-amber-600",
    tint: "border-amber-500/30 bg-amber-500/5",
    dot: "bg-amber-500",
  },
  blocked: {
    label: "Not ready to merge",
    short: "Blocked",
    icon: XCircle,
    text: "text-red-600",
    tint: "border-red-500/30 bg-red-500/5",
    dot: "bg-red-500",
  },
  pending: {
    label: "Checking…",
    short: "Checking",
    icon: Loader2,
    text: "text-muted-foreground",
    tint: "",
    dot: "bg-zinc-400 animate-pulse",
  },
};

/** Reasons shown before the "+n more" toggle. */
const SHOWN = 5;

/** "Claude review and Ticket check" */
const listNames = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** The one answer to "can this be merged?", on top of the overview. */
export function MergeVerdictBanner({
  verdict,
  onJump,
}: {
  verdict: MergeVerdict;
  onJump: (path: string, line: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { label, icon: Icon, text, tint } = MERGE_LEVELS[verdict.level];
  const running = listNames(verdict.waiting);
  const shown = expanded ? verdict.reasons : verdict.reasons.slice(0, SHOWN);
  const hidden = verdict.reasons.length - shown.length;

  return (
    <section className={cn("max-w-4xl rounded-lg border", tint)}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-2.5">
        <Icon className={cn("size-4 shrink-0", text, verdict.level === "pending" && "animate-spin")} />
        <h3 className="text-sm font-semibold">{label}</h3>
        {running && (
          // Pending names what it waits for; any other level only hints that more may follow.
          <span className="text-xs text-muted-foreground">
            {verdict.level === "pending" ? `${running} still running` : `${running} still running, more may follow`}
          </span>
        )}
      </header>
      {shown.length > 0 && (
        <ul className="space-y-0.5 px-4 pb-2.5">
          {shown.map((r, i) => (
            <Reason key={i} reason={r} onJump={onJump} />
          ))}
          {verdict.reasons.length > SHOWN && (
            <li>
              <button
                onClick={() => setExpanded((v) => !v)}
                className="pl-6 text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                {expanded ? "Show less" : `+${hidden} more`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function Reason({ reason: r, onJump }: { reason: MergeReason; onJump: (path: string, line: number) => void }) {
  const Icon = r.blocking ? XCircle : AlertCircle;
  const jump = r.path && r.line !== undefined;
  const body = (
    <>
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", r.blocking ? "text-red-600" : "text-amber-600")} />
      <span className="min-w-0 flex-1 truncate">
        <InlineCode text={r.text} />
      </span>
      {jump && (
        <span className="shrink-0 font-mono text-xs text-muted-foreground" title={r.path}>
          {r.path!.split("/").pop()}:{r.line}
        </span>
      )}
    </>
  );
  return (
    <li>
      {jump ? (
        <button
          onClick={() => onJump(r.path!, r.line!)}
          title={r.text}
          className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-start gap-2.5 rounded px-1.5 py-0.5 text-left text-sm hover:bg-muted/60"
        >
          {body}
        </button>
      ) : (
        <div className="flex items-start gap-2.5 py-0.5 text-sm" title={r.text}>
          {body}
        </div>
      )}
    </li>
  );
}
