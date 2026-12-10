import { useState } from "react";
import { Check, ChevronDown, ChevronRight, ExternalLink, Eye, Target } from "lucide-react";
import type { Group, PullMeta } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { FileBlock } from "@/lib/diff";
import { fileUrl } from "@/lib/links";
import { allViewed, type GroupFile } from "@/lib/review";
import { InlineCode } from "./InlineCode";
import { cn } from "@/lib/utils";
import { DiffView, type ArchitectApi, type CommentsApi, type ExistingLookup } from "./DiffView";

interface Props {
  section: Group;
  files: GroupFile[];
  meta: PullMeta;
  comments: CommentsApi;
  existing: ExistingLookup;
  architect: ArchitectApi;
  reactionsSupported: boolean;
  /** Hashes of the hunks you viewed. */
  viewed: Set<string>;
  onToggleViewed: (hashes: string[], on: boolean) => void;
  /** Every hunk of the group viewed. */
  done: boolean;
  /** Mark the group viewed and move on (or unmark it when done). */
  onDone: () => void;
  /** Title of the group "Done" moves to, if any. */
  nextTitle?: string;
}

/** DOM id of a file block, so the sidebar can scroll to it. */
export function fileBlockId(path: string): string {
  return `file-${encodeURIComponent(path)}`;
}

interface FileBlocksProps {
  blocks: FileBlock[];
  meta: PullMeta;
  comments: CommentsApi;
  existing: ExistingLookup;
  architect: ArchitectApi;
  reactionsSupported: boolean;
}

/** The per-file diff list: a linked file header plus its hunks. */
export function FileBlocks({
  blocks,
  meta,
  comments,
  existing,
  architect,
  reactionsSupported,
}: FileBlocksProps) {
  return (
    <>
      {blocks.map((block, i) => {
        const href = fileUrl(meta, block.path);
        return (
          <div
            key={`${block.path}-${i}`}
            id={fileBlockId(block.path)}
            className="space-y-1 scroll-mt-24"
          >
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                {block.path}
                <ExternalLink className="size-3" />
              </a>
            ) : (
              <div className="font-mono text-xs text-muted-foreground">{block.path}</div>
            )}
            <DiffView
              path={block.path}
              hunks={block.hunks}
              comments={comments}
              existing={existing}
              architect={architect}
              reactionsSupported={reactionsSupported}
            />
          </div>
        );
      })}
    </>
  );
}

/** A group's files, each with a "viewed" box; viewed and optional files fold away. */
export function SectionContent({
  section,
  files,
  meta,
  comments,
  existing,
  architect,
  reactionsSupported,
  viewed,
  onToggleViewed,
  done,
  onDone,
  nextTitle,
}: Props) {
  // Files you opened or closed by hand; otherwise viewed and optional files start folded.
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const viewedFiles = files.filter((f) => allViewed(f.hashes, viewed)).length;

  return (
    <div className="space-y-3">
      <div className="sticky top-0 z-10 -mx-6 space-y-1.5 border-b bg-background px-6 pb-3 pt-6">
        <div className="flex items-center gap-2">
          {section.optional ? (
            <Badge variant="outline" className="bg-muted/50 font-normal text-muted-foreground">
              {section.optional}
            </Badge>
          ) : (
            <Badge variant={section.importance}>{section.importance}</Badge>
          )}
          <h2 className="min-w-0 flex-1 text-xl font-semibold leading-tight">{section.title}</h2>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {viewedFiles}/{files.length} files viewed
          </span>
          <Button
            variant={done ? "default" : "outline"}
            size="sm"
            className={cn("shrink-0", done && "bg-emerald-600 hover:bg-emerald-700")}
            onClick={onDone}
            title={done ? "Mark as not viewed" : "Mark every file viewed and go to the next group (m)"}
          >
            <Check className="size-4" />
            <span className="max-w-52 truncate">
              {done ? "Reviewed" : nextTitle ? `Done, next: ${nextTitle}` : "Done"}
            </span>
            <kbd className="ml-0.5 text-[10px] opacity-60">m</kbd>
          </Button>
        </div>
        {section.summary && <p className="text-sm text-muted-foreground">{section.summary}</p>}
      </div>

      {section.checks && section.checks.length > 0 ? (
        <div className="rounded-md border border-blue-500/25 bg-blue-500/5 px-3 py-2 text-sm">
          <div className="flex items-center gap-1.5 font-medium text-blue-700 dark:text-blue-400">
            <Target className="size-4" /> What to check
          </div>
          <ul className="mt-1 space-y-0.5 pl-6">
            {section.checks.map((c, i) => (
              <li key={i} className="list-disc">
                <InlineCode text={c} />
              </li>
            ))}
          </ul>
        </div>
      ) : section.optional ? (
        <p className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <Eye className="size-4" /> Optional: files stay folded. Open one only if you want to.
        </p>
      ) : null}

      {files.map((f) => {
        const isViewed = allViewed(f.hashes, viewed);
        const open = manual[f.path] ?? !(isViewed || section.optional);
        const href = fileUrl(meta, f.path);
        return (
          <div key={f.path} id={fileBlockId(f.path)} data-file={f.path} className="scroll-mt-28 overflow-hidden rounded-md border">
            <div className={cn("flex items-center gap-2 bg-muted/40 px-2 py-1.5 text-xs", isViewed && "text-muted-foreground")}>
              <input
                type="checkbox"
                checked={isViewed}
                onChange={() => onToggleViewed(f.hashes, !isViewed)}
                title="Viewed (v)"
                className="size-3.5 shrink-0 accent-emerald-600"
              />
              <button
                type="button"
                onClick={() => setManual((m) => ({ ...m, [f.path]: !open }))}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                <span className="truncate font-mono" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 font-mono text-emerald-600">+{f.added}</span>
                <span className="shrink-0 font-mono text-red-600">−{f.removed}</span>
              </button>
              {href && (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  title="Open on host"
                  className="shrink-0 rounded p-0.5 hover:bg-muted hover:text-foreground"
                >
                  <ExternalLink className="size-3" />
                </a>
              )}
            </div>
            {open && (
              <div className="border-t [&>div]:rounded-none [&>div]:border-0">
                <DiffView
                  path={f.path}
                  hunks={f.hunks}
                  comments={comments}
                  existing={existing}
                  architect={architect}
                  reactionsSupported={reactionsSupported}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
