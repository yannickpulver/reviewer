import { ExternalLink, Loader2, RotateCw } from "lucide-react";
import type { AcCheck, AcCriterion, AcStatus } from "@/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type AcState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  /** `check` is null when the PR/MR names no Jira ticket. */
  | { status: "done"; check: AcCheck | null };

const STATUS_STYLES: Record<AcStatus, string> = {
  met: "bg-emerald-500/15 text-emerald-700",
  partial: "bg-amber-500/20 text-amber-700",
  missing: "bg-red-500/15 text-red-700",
  later: "bg-zinc-500/15 text-zinc-600",
};

const STATUS_LABELS: Record<AcStatus, string> = {
  met: "Met",
  partial: "Partly",
  missing: "Missing",
  later: "Later",
};

interface Props {
  state: AcState;
  onRun: (force?: boolean) => void;
  onJump: (path: string, line: number) => void;
}

/** Overview section: the Jira ticket's acceptance criteria, checked against the diff. */
export function TicketCheck({ state, onRun, onJump }: Props) {
  if (state.status === "idle" || (state.status === "done" && !state.check)) return null;

  if (state.status === "loading") {
    return (
      <Section>
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Checking the Jira ticket's acceptance criteria…
        </p>
      </Section>
    );
  }

  if (state.status === "error") {
    return (
      <Section action={<Rerun onClick={() => onRun(true)} />}>
        <p className="text-sm text-red-600">{state.message}</p>
      </Section>
    );
  }

  const { ticket, scope, summary, criteria } = state.check!;
  const parent = ticket.parent;
  return (
    <Section action={<Rerun onClick={() => onRun(true)} />}>
      <div className="space-y-0.5 text-sm">
        <IssueLink url={ticket.url} issueKey={ticket.key} summary={ticket.summary} />
        {parent && (
          <div className="text-xs text-muted-foreground">
            Part of <IssueLink url={parent.url} issueKey={parent.key} summary={parent.summary} />
          </div>
        )}
      </div>
      {scope && <p className="text-xs text-muted-foreground">{scope}</p>}
      <p className="text-sm font-medium">{summary}</p>
      {criteria.length > 0 && (
        <ul className="space-y-1.5">
          {criteria.map((c, i) => (
            <Criterion key={i} criterion={c} onJump={onJump} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function Criterion({ criterion: c, onJump }: { criterion: AcCriterion; onJump: Props["onJump"] }) {
  const jump = c.anchored && c.path && c.line !== undefined;
  return (
    <li className="flex items-start gap-3 rounded-md border px-3 py-2">
      <span
        className={cn(
          "mt-0.5 w-16 shrink-0 rounded-md px-2 py-0.5 text-center text-xs font-medium",
          STATUS_STYLES[c.status],
        )}
      >
        {STATUS_LABELS[c.status]}
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-sm">{c.text}</div>
        {c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}
        {jump && (
          <button
            onClick={() => onJump(c.path!, c.line!)}
            className="font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            {c.path}:{c.line}
          </button>
        )}
      </div>
    </li>
  );
}

function Section({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="max-w-4xl space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        Ticket
        {action && <span className="ml-auto">{action}</span>}
      </h3>
      {children}
    </div>
  );
}

function Rerun({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon" title="Check again" className="size-6" onClick={onClick}>
      <RotateCw className="size-3.5" />
    </Button>
  );
}

function IssueLink({ url, issueKey, summary }: { url?: string; issueKey: string; summary: string }) {
  const label = (
    <>
      <span className="font-mono">{issueKey}</span> {summary}
    </>
  );
  if (!url) return <span>{label}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
      {label} <ExternalLink className="size-3 shrink-0" />
    </a>
  );
}
