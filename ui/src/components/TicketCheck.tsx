import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Loader2,
  RotateCw,
  XCircle,
} from "lucide-react";
import type { AcCheck, AcCriterion, AcStatus } from "@/types";
import { Button } from "@/components/ui/button";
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
const ORDER: AcStatus[] = ["missing", "partial", "later", "met"];

const STATUS: Record<AcStatus, { label: string; icon: typeof CheckCircle2; text: string; bar: string }> = {
  missing: { label: "missing", icon: XCircle, text: "text-red-600", bar: "bg-red-500" },
  partial: { label: "partly", icon: AlertCircle, text: "text-amber-600", bar: "bg-amber-500" },
  later: { label: "later", icon: Clock, text: "text-zinc-500", bar: "bg-zinc-300" },
  met: { label: "met", icon: CheckCircle2, text: "text-emerald-600", bar: "bg-emerald-500" },
};

/** Problems start open, the rest stays one line until clicked. */
const OPEN_BY_DEFAULT = new Set<AcStatus>(["missing", "partial"]);

interface Props {
  state: AcState;
  onRun: (force?: boolean) => void;
  onJump: (path: string, line: number) => void;
}

/** The Jira ticket's acceptance criteria, checked against the diff. */
export function TicketCheck({ state, onRun, onJump }: Props) {
  if (!ticketVisible(state)) return null;

  return (
    <section className="rounded-lg border">
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <h3 className="text-sm font-semibold">Acceptance criteria</h3>
        {state.status !== "loading" && (
          <Button
            variant="ghost"
            size="icon"
            title="Check again"
            className="ml-auto size-6"
            onClick={() => onRun(true)}
          >
            <RotateCw className="size-3.5" />
          </Button>
        )}
      </header>
      {state.status === "loading" && (
        <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Checking the Jira ticket, takes about a minute…
        </p>
      )}
      {state.status === "error" && <p className="px-4 py-3 text-sm text-red-600">{state.message}</p>}
      {state.status === "done" && state.check && (
        <CheckBody key={state.check.summary} check={state.check} onJump={onJump} />
      )}
    </section>
  );
}

function CheckBody({ check, onJump }: { check: AcCheck; onJump: Props["onJump"] }) {
  const { ticket, scope, summary, criteria } = check;
  const sorted = ORDER.flatMap((s) => criteria.filter((c) => c.status === s));
  const [open, setOpen] = useState(
    () => new Set(sorted.flatMap((c, i) => (OPEN_BY_DEFAULT.has(c.status) ? [i] : []))),
  );
  const toggle = (i: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <>
      <div className="space-y-3 px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <IssueLink url={ticket.url} issueKey={ticket.key} summary={ticket.summary} className="text-sm" />
          {ticket.parent && (
            <IssueLink
              url={ticket.parent.url}
              issueKey={ticket.parent.key}
              summary={ticket.parent.summary}
              prefix="Part of"
              className="text-xs text-muted-foreground"
            />
          )}
        </div>
        {criteria.length > 0 && <StatusBar criteria={criteria} />}
        <p className="text-sm font-medium leading-snug">
          <Inline text={summary} />
        </p>
        {scope && (
          <p className="line-clamp-2 text-xs text-muted-foreground" title={scope}>
            <Inline text={scope} />
          </p>
        )}
      </div>
      {sorted.length > 0 && (
        <ul className="divide-y border-t">
          {sorted.map((c, i) => (
            <Criterion key={i} criterion={c} open={open.has(i)} onToggle={() => toggle(i)} onJump={onJump} />
          ))}
        </ul>
      )}
    </>
  );
}

/** One bar split by status, plus the counts: the verdict at a glance. */
function StatusBar({ criteria }: { criteria: AcCriterion[] }) {
  const counts = ORDER.map((s) => ({ s, n: criteria.filter((c) => c.status === s).length })).filter(
    ({ n }) => n > 0,
  );
  return (
    <div className="space-y-1.5">
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {counts.map(({ s, n }) => (
          <div key={s} className={STATUS[s].bar} style={{ flexGrow: n }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {counts.map(({ s, n }) => (
          <span key={s} className="flex items-center gap-1">
            <span className={cn("size-2 rounded-full", STATUS[s].bar)} />
            {n} {STATUS[s].label}
          </span>
        ))}
      </div>
    </div>
  );
}

function Criterion({
  criterion: c,
  open,
  onToggle,
  onJump,
}: {
  criterion: AcCriterion;
  open: boolean;
  onToggle: () => void;
  onJump: Props["onJump"];
}) {
  const { icon: Icon, text, label } = STATUS[c.status];
  const jump = c.anchored && c.path && c.line !== undefined;
  const expandable = !!c.note || !!jump;
  return (
    <li>
      <button
        onClick={expandable ? onToggle : undefined}
        className={cn(
          "flex w-full items-start gap-2.5 px-4 py-2 text-left text-sm",
          expandable && "hover:bg-muted/50",
        )}
      >
        <Icon className={cn("mt-0.5 size-4 shrink-0", text)} aria-label={label} />
        <span className={cn("min-w-0 flex-1", !open && "line-clamp-2")}>
          {c.id && (
            <span className="mr-1.5 rounded bg-muted px-1 py-px font-mono text-[11px] text-muted-foreground">
              {c.id}
            </span>
          )}
          {c.text}
        </span>
        {expandable && (
          <ChevronRight
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
        )}
      </button>
      {open && expandable && (
        <div className="space-y-1 pb-2.5 pl-[2.625rem] pr-4">
          {c.note && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              <Inline text={c.note} />
            </p>
          )}
          {jump && (
            <button
              onClick={() => onJump(c.path!, c.line!)}
              title={c.path}
              className="font-mono text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {c.path!.split("/").pop()}:{c.line}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** Plain text with `backtick` spans rendered as code. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={i} className="rounded bg-muted px-1 py-px font-mono text-[0.9em] text-foreground/80">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

function IssueLink({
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
