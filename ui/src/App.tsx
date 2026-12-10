import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Loader2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { QueueEntry } from "./types";
import { getQueue } from "./api";
import { cn } from "@/lib/utils";
import { Centered, Review } from "./Review";
import { MERGE_LEVELS } from "./components/MergeVerdict";

/**
 * The queued reviews. The server preloads them in the background; a review
 * mounts on first visit and stays mounted, so drafts survive switching.
 */
export function App() {
  const [queue, setQueue] = useState<QueueEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const [visited, setVisited] = useState<number[]>([0]);

  // A queue keeps polling so the column shows the reviews loading in the background.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const q = await getQueue();
        if (cancelled) return;
        setQueue(q);
        if (q.length > 1) timer = setTimeout(poll, 2000);
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
      }
    }
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  function show(slot: number) {
    setCurrent(slot);
    setVisited((prev) => (prev.includes(slot) ? prev : [...prev, slot]));
  }

  /** The next review still waiting for a verdict, wrapping around the queue. */
  function nextAfter(slot: number): QueueEntry | undefined {
    const open = (queue ?? []).filter((e) => !e.submitted && e.slot !== slot);
    return open.find((e) => e.slot > slot) ?? open[0];
  }

  if (error) return <Centered>⚠️ {error}</Centered>;
  if (!queue) {
    return (
      <Centered>
        <Loader2 className="size-5 animate-spin" /> Loading review…
      </Centered>
    );
  }

  return (
    <div className="flex h-screen">
      {queue.length > 1 && <QueueColumn queue={queue} current={current} onSelect={show} />}
      <div className="min-w-0 flex-1">
        {visited.map((slot) => {
          const next = nextAfter(slot);
          return (
            <div key={slot} className={slot === current ? "h-full" : "hidden"}>
              <Review
                slot={slot}
                visible={slot === current}
                onSubmitted={() => getQueue().then(setQueue, () => {})}
                onNext={next ? () => show(next.slot) : undefined}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const COLLAPSED_KEY = "reviewer.queueCollapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Status of a queued review in words, so it never hangs on colour alone. */
function statusLabel(e: QueueEntry): string {
  if (e.submitted) return "Reviewed";
  if (e.status === "fetching") return "Fetching";
  if (e.status === "grouping") return "Grouping";
  if (e.status === "error") return "Failed";
  return e.verdict ? MERGE_LEVELS[e.verdict].short : "";
}

/** "142 lines" to read, "+ 80 to skim" when there's optional noise. */
function sizeLabel(e: QueueEntry): string | null {
  if (!e.size) return null;
  const { must, optional } = e.size;
  return `${must} line${must === 1 ? "" : "s"}${optional ? ` · ${optional} to skim` : ""}`;
}

/** The queued reviews down the left edge; folds down to their numbers. */
function QueueColumn({
  queue,
  current,
  onSelect,
}: {
  queue: QueueEntry[];
  current: number;
  onSelect: (slot: number) => void;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const done = queue.filter((e) => e.submitted).length;
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      } catch {
        // Private window: the column just won't remember.
      }
      return !c;
    });
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <nav
      className={cn(
        "flex h-full shrink-0 flex-col border-r bg-muted/40 transition-[width]",
        collapsed ? "w-14" : "w-60",
      )}
    >
      <div className={cn("flex items-center gap-2 px-3 pb-2 pt-3", collapsed && "justify-center px-0")}>
        {!collapsed && (
          <>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Queue</span>
            <span className="text-xs text-muted-foreground">
              {done}/{queue.length} reviewed
            </span>
          </>
        )}
        <button
          type="button"
          onClick={toggle}
          title={collapsed ? "Show queue" : "Fold queue"}
          className={cn(
            "rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
            !collapsed && "ml-auto",
          )}
        >
          <Toggle className="size-4" />
        </button>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-2">
        {queue.map((e) => {
          const active = e.slot === current;
          const label = statusLabel(e);
          return collapsed ? (
            <button
              key={e.slot}
              type="button"
              onClick={() => onSelect(e.slot)}
              title={`#${e.id} ${e.title} — ${e.author}${label ? ` · ${label}` : ""}`}
              className={cn(
                "flex w-full flex-col items-center gap-1 rounded-md py-2 transition-colors",
                active ? "bg-background shadow-[0_0_0_1px_var(--border)]" : "hover:bg-muted",
              )}
            >
              <QueueStatusIcon entry={e} />
              <span className="font-mono text-[10px]">{e.id}</span>
            </button>
          ) : (
            <button
              key={e.slot}
              type="button"
              onClick={() => onSelect(e.slot)}
              title={e.title}
              className={cn(
                "block w-full rounded-md px-2.5 py-2 text-left transition-colors",
                active ? "bg-background shadow-[0_0_0_1px_var(--border)]" : "hover:bg-muted",
              )}
            >
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <QueueStatusIcon entry={e} />
                <span className="font-mono">#{e.id}</span>
                <span className="ml-auto">{label}</span>
              </div>
              <div className={cn("mt-1 line-clamp-2 text-sm font-medium leading-snug", e.submitted && "text-muted-foreground")}>
                {e.title}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {e.author}
                {sizeLabel(e) && ` · ${sizeLabel(e)}`}
              </div>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function QueueStatusIcon({ entry }: { entry: QueueEntry }) {
  if (entry.submitted) return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />;
  switch (entry.status) {
    case "fetching":
      return <Loader2 className="size-3.5 shrink-0 animate-spin" />;
    case "grouping":
      return <Loader2 className="size-3.5 shrink-0 animate-spin opacity-50" />;
    case "error":
      return <AlertTriangle className="size-3.5 shrink-0 text-red-600" />;
    case "ready":
      // A filled dot for the merge verdict, so it never reads as the "submitted" check.
      return entry.verdict ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <span
            className={cn("size-2 rounded-full", MERGE_LEVELS[entry.verdict].dot)}
            aria-label={MERGE_LEVELS[entry.verdict].label}
          />
        </span>
      ) : (
        <Circle className="size-3.5 shrink-0" />
      );
  }
}
