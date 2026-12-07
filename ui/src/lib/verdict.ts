import type { MergeVerdict, ReviewAction } from "../types";

/**
 * The submit action the merge verdict suggests: approve what is ready, request
 * changes only when the code or the ticket blocks (not CI or conflicts, which
 * the author fixes without a review), and comment otherwise.
 */
export function suggestedAction(verdict: MergeVerdict | null): ReviewAction {
  if (verdict?.level === "ready") return "approve";
  if (
    verdict?.level === "blocked" &&
    verdict.reasons.some((r) => r.blocking && (r.kind === "finding" || r.kind === "criterion"))
  ) {
    return "request_changes";
  }
  return "comment";
}
