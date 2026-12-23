import { ApiError } from "./api";

export interface FeedState {
  lastSuccessAt: number | null;
  failing: boolean;
}

export interface LiveStatus {
  tone: "live" | "paused" | "failing";
  text: string;
}

export const initialFeed: FeedState = { lastSuccessAt: null, failing: false };

export function feedSucceeded(_state: FeedState, at: number): FeedState {
  return { lastSuccessAt: at, failing: false };
}

export function feedFailed(state: FeedState): FeedState {
  return { ...state, failing: true };
}

/** "failed" means nothing has ever loaded, so there is no data worth showing. */
export function feedView({ lastSuccessAt, failing }: FeedState): "loading" | "failed" | "ready" {
  if (lastSuccessAt !== null) return "ready";
  return failing ? "failed" : "loading";
}

export function liveStatus(
  { lastSuccessAt, failing }: FeedState,
  live: boolean,
  formatTime: (at: number) => string,
): LiveStatus {
  if (!live) return { tone: "paused", text: "Live updates paused" };
  if (failing) {
    const since = lastSuccessAt === null ? "" : ` · last updated ${formatTime(lastSuccessAt)}`;
    return { tone: "failing", text: `Updates failing${since}` };
  }
  if (lastSuccessAt === null) return { tone: "paused", text: "Connecting…" };
  return { tone: "live", text: "Monitoring live traffic" };
}

/** An expired session signs the user out, so it is reported even in the middle of an outage. */
export function mustReport(error: unknown, requested: boolean): boolean {
  return requested || (error instanceof ApiError && error.status === 401);
}

/** Limits a polled source to one toast per outage; a failure the user asked for always shows. */
export function createOutageNotice() {
  let down = false;
  return {
    failed(requested: boolean): boolean {
      const notify = requested || !down;
      down = true;
      return notify;
    },
    succeeded() {
      down = false;
    },
  };
}
