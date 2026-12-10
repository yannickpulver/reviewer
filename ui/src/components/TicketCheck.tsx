import { AlertCircle, CheckCircle2, Clock, ExternalLink, XCircle } from "lucide-react";
import type { AcCheck, AcCriterion, AcStatus } from "@/types";
import { cn } from "@/lib/utils";

export type AcState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  /** `check` is null when the PR/MR names no Jira ticket. */
  | { status: "done"; check: AcCheck | null };

/** Whether the ticket panel shows anything at all. */
export function ticketVisible(state: AcState): boolean {
  return state.status !== "idle" && !(state.status === "done" && !state.check);
}

/** Most urgent first: the list leads with what still needs work. */
export const AC_ORDER: AcStatus[] = ["missing", "partial", "later", "met"];

export const AC_STATUS: Record<AcStatus, { label: string; icon: typeof CheckCircle2; text: string; bar: string }> = {
  missing: { label: "missing", icon: XCircle, text: "text-red-600", bar: "bg-red-500" },
  partial: { label: "partly", icon: AlertCircle, text: "text-amber-600", bar: "bg-amber-500" },
  later: { label: "later", icon: Clock, text: "text-zinc-500", bar: "bg-zinc-300" },
  met: { label: "met", icon: CheckCircle2, text: "text-emerald-600", bar: "bg-emerald-500" },
};

/** One bar split by status, plus the counts: the verdict at a glance. */
export function StatusBar({ criteria }: { criteria: AcCriterion[] }) {
  const counts = AC_ORDER.map((s) => ({ s, n: criteria.filter((c) => c.status === s).length })).filter(
    ({ n }) => n > 0,
  );
  return (
    <div className="space-y-1.5">
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {counts.map(({ s, n }) => (
          <div key={s} className={AC_STATUS[s].bar} style={{ flexGrow: n }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {counts.map(({ s, n }) => (
          <span key={s} className="flex items-center gap-1">
            <span className={cn("size-2 rounded-full", AC_STATUS[s].bar)} />
            {n} {AC_STATUS[s].label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function IssueLink({
  url,
  issueKey,
  summary,
  prefix,
  className,
}: {
  url?: string;
  issueKey: string;
  summary: string;
  prefix?: string;
  className?: string;
}) {
  const body = (
    <>
      {prefix && <span>{prefix} </span>}
      <span className="font-mono">{issueKey}</span> <span title={summary}>{summary}</span>
    </>
  );
  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="truncate hover:underline">
          {body}
        </a>
      ) : (
        <span className="truncate">{body}</span>
      )}
      {url && <ExternalLink className="size-3 shrink-0 opacity-60" />}
    </div>
  );
}
