import { createContext, useContext } from "react";
import type {
  AcCheck,
  ArchitectReview,
  DiffScope,
  FileContext,
  MergeVerdict,
  PhoneTestResponse,
  Platform,
  QueueEntry,
  Reaction,
  RefreshResponse,
  ReviewAction,
  ReviewApiResponse,
  ReviewComment,
  ReviewPayload,
  SavedReview,
  VerdictBody,
  VerdictResponse,
} from "./types";

export async function getQueue(): Promise<QueueEntry[]> {
  const res = await fetch("/api/queue");
  if (!res.ok) throw new Error(`Failed to load reviews (${res.status})`);
  return res.json();
}

/** The API of one queued review, served under `/api/s/<slot>/`. */
export function createApi(slot: number) {
  const base = `/api/s/${slot}`;

  async function post<T>(path: string, label: string, body?: unknown): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      ...(body !== undefined && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `${label} failed (${res.status})`);
    return data;
  }

  return {
    /** Load a description image through the server, with the host CLI's credentials. */
    imageUrl: (url: string) => `${base}/image?url=${encodeURIComponent(url)}`,

    async getReview(): Promise<ReviewApiResponse> {
      const res = await fetch(`${base}/review`);
      if (!res.ok) throw new Error(`Failed to load review (${res.status})`);
      return res.json();
    },

    submitReview: (
      comments: ReviewComment[],
      summary: string,
      action: ReviewAction,
    ): Promise<{ url: string }> => post("/review", "Submit", { comments, summary, action }),

    /** The file on the PR/MR side, to show unchanged lines around hunks. */
    async getFile(path: string): Promise<FileContext> {
      const res = await fetch(`${base}/file?path=${encodeURIComponent(path)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Loading ${path} failed (${res.status})`);
      return data;
    },

    refreshReview: (): Promise<RefreshResponse> => post("/refresh", "Refresh"),

    /** Drafts and viewed hunks saved for this PR/MR, from this or an earlier run. */
    async getState(): Promise<SavedReview> {
      const res = await fetch(`${base}/state`);
      if (!res.ok) throw new Error(`Loading saved review failed (${res.status})`);
      return res.json();
    },

    async putState(state: SavedReview): Promise<void> {
      const res = await fetch(`${base}/state`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
      });
      if (!res.ok) throw new Error(`Saving review failed (${res.status})`);
    },

    /** Show the whole PR/MR, or only what changed since your last review. */
    setScope: async (scope: DiffScope): Promise<ReviewPayload> =>
      (await post<{ payload: ReviewPayload }>("/scope", "Switch", { scope })).payload,

    runArchitectReview: (force = false): Promise<ArchitectReview> =>
      post(`/architect-review${force ? "?force=1" : ""}`, "Review"),

    /** The Jira acceptance-criteria check; null when the PR/MR names no ticket. */
    runAcCheck: async (force = false): Promise<AcCheck | null> =>
      (await post<{ check: AcCheck | null }>(`/ac-check${force ? "?force=1" : ""}`, "Ticket check")).check,

    /** Whether the PR/MR can be merged; null once it is merged or closed. Fails (409) until the review is ready. */
    getVerdict: async (dismissed: number[]): Promise<MergeVerdict | null> =>
      (await post<VerdictResponse>("/verdict", "Verdict", { dismissed } satisfies VerdictBody)).verdict,

    /** The phone test so far: status, screenshots, and the result once done. */
    async getPhoneTest(): Promise<PhoneTestResponse> {
      const res = await fetch(`${base}/phone-test`);
      if (!res.ok) throw new Error(`Loading the phone test failed (${res.status})`);
      return res.json();
    },

    /** Start the phone test on one platform; returns at once, poll getPhoneTest for progress. */
    startPhoneTest: (platform: Platform): Promise<PhoneTestResponse> =>
      post(`/phone-test?platform=${platform}`, "Phone test"),

    phoneShotUrl: (platform: Platform, name: string, run: number) =>
      `${base}/phone-test/${platform}/shot/${encodeURIComponent(name)}?run=${run}`,

    toggleReaction: async (
      commentId: string,
      content: string,
      remove: boolean,
    ): Promise<Reaction[]> =>
      (await post<{ reactions: Reaction[] }>("/react", "Reaction", { commentId, content, remove }))
        .reactions,

    askClaude: (
      path: string,
      line: number,
      code: string,
      question: string,
    ): Promise<{ answer: string }> => post("/ask", "Ask", { path, line, code, question }),
  };
}

export type Api = ReturnType<typeof createApi>;

/** The API of the review a component is rendered in. */
export const ApiContext = createContext<Api>(createApi(0));

export const useApi = () => useContext(ApiContext);
