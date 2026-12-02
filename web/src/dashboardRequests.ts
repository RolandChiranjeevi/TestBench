import { byQueue } from "./agentruns";

interface Row { id: number; status: string; queuePosition: number | null; finishedAt: string | null }

/**
 * The rows of the Dashboard's Requests card: every open request first (the one being worked on, then those waiting, in the order an agent gets them), then the latest finished one,
 * at most `max` in all. With nothing open the card still shows what happened last.
 */
export function dashboardRequests<T extends Row>(list: readonly T[], max = 5): T[] {
  const open = list.filter((r) => r.status === "pending" || r.status === "claimed").sort(byQueue);
  const last = list.filter((r) => r.status !== "pending" && r.status !== "claimed").sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "") || b.id - a.id)[0];
  return [...open, ...(last ? [last] : [])].slice(0, max);
}
