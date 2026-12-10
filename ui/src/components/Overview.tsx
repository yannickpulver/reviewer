import { ArrowRight, ExternalLink } from "lucide-react";
import type { MergeVerdict, PullMeta } from "@/types";
import { useApi } from "@/api";
import { Button } from "@/components/ui/button";
import { cleanDescription, descriptionUrl } from "@/lib/links";
import { Markdown } from "./Markdown";
import { MergeVerdictBanner } from "./MergeVerdict";
import { Acceptance } from "./Acceptance";
import { usePhoneTest } from "./PhoneTest";
import type { AcState } from "./TicketCheck";

interface Props {
  meta: PullMeta;
  /** "All changes" vs. "Since your review", when you reviewed before. */
  scopeSwitch?: React.ReactNode;
  /** Opens the first group still to review; absent when there is nothing to review. */
  onStart?: () => void;
  /** Label of the start button: "Start review" or "Continue review". */
  startLabel: string;
  ticket: AcState;
  onRunTicketCheck: (force?: boolean) => void;
  onJump: (path: string, line: number) => void;
  /** Whether it can be merged; null while not loaded or for a merged/closed PR/MR. */
  verdict: MergeVerdict | null;
}

/** First page of a review: verdict, description, ticket. The groups live in the sidebar. */
export function Overview({
  meta,
  scopeSwitch,
  onStart,
  startLabel,
  ticket,
  onRunTicketCheck,
  onJump,
  verdict,
}: Props) {
  const api = useApi();
  const description = cleanDescription(meta.description).trim();
  const phone = usePhoneTest();

  return (
    <div className="space-y-6">
      <div className="sticky top-0 z-10 -mx-6 space-y-1 border-b bg-background px-6 pb-3 pt-6">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold">{meta.title}</h2>
          {onStart && (
            <Button size="sm" className="ml-auto shrink-0" onClick={onStart}>
              {startLabel} <ArrowRight className="size-4" />
              <kbd className="ml-1 text-[10px] opacity-70">m</kbd>
            </Button>
          )}
        </div>
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {meta.author}
          <span>·</span>
          <span className="font-mono text-xs">
            {meta.headRef} → {meta.baseRef}
          </span>
          {meta.url && (
            <a
              href={meta.url}
              target="_blank"
              rel="noreferrer"
              className="ml-1 inline-flex items-center gap-1 hover:text-foreground hover:underline"
            >
              {meta.host} #{meta.id} <ExternalLink className="size-3" />
            </a>
          )}
        </p>
        {scopeSwitch && <div className="max-w-sm">{scopeSwitch}</div>}
      </div>

      {verdict && <MergeVerdictBanner verdict={verdict} onJump={onJump} />}

      {description ? (
        <Markdown
          html
          className="min-w-0 max-w-4xl text-sm"
          imageSrc={(src) => api.imageUrl(descriptionUrl(meta, src))}
          linkHref={(href) => (href.startsWith("#") ? href : descriptionUrl(meta, href))}
        >
          {description}
        </Markdown>
      ) : (
        <p className="text-sm text-muted-foreground">
          {meta.host === "local" ? "Local branch — no description." : "No description provided."}
        </p>
      )}

      <div className="max-w-4xl">
        <Acceptance ticket={ticket} onRunTicket={onRunTicketCheck} phone={phone} onJump={onJump} headSha={meta.headSha} />
      </div>
    </div>
  );
}
