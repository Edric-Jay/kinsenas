/**
 * Offline mode for a signed-in user. The last workspace loaded is kept on this device, so the app opens
 * without a connection; new transactions added offline wait in a queue and are saved when the connection
 * returns. Both are tied to the user and cleared on sign-out (the queue only once it is empty or discarded).
 */
import type { TransactionInput } from "@/lib/domain/mutate";
import type { WorkspaceData } from "@/lib/domain/types";

const CACHE_KEY = "kinsenas.offline-cache.v1";
const QUEUE_KEY = "kinsenas.offline-queue.v1";
export const QUEUE_CHANGED = "kinsenas-offline-queue";
const QUEUE_MAX = 200;

export type CachedWorkspace = { userId: string; email: string | null; data: WorkspaceData; savedAt: string };
export type QueuedTransaction = { id: string; userId: string; input: TransactionInput; queuedAt: string; error?: string };

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function readCache(userId: string): CachedWorkspace | null {
  const cached = readJson<CachedWorkspace>(CACHE_KEY);
  return cached && cached.userId === userId && cached.data ? cached : null;
}

export function writeCache(userId: string, email: string | null, data: WorkspaceData) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ userId, email, data, savedAt: new Date().toISOString() }));
  } catch {
    // Storage full or blocked: the app still works online.
  }
}

export function clearCache() {
  localStorage.removeItem(CACHE_KEY);
}

export function readQueue(userId: string): QueuedTransaction[] {
  const queue = readJson<QueuedTransaction[]>(QUEUE_KEY);
  return Array.isArray(queue) ? queue.filter((item) => item.userId === userId) : [];
}

function writeQueue(items: QueuedTransaction[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  window.dispatchEvent(new Event(QUEUE_CHANGED));
}

export function enqueue(userId: string, input: TransactionInput): boolean {
  const all = readJson<QueuedTransaction[]>(QUEUE_KEY) ?? [];
  if (all.length >= QUEUE_MAX) return false;
  writeQueue([...all, { id: crypto.randomUUID(), userId, input, queuedAt: new Date().toISOString() }]);
  return true;
}

export function dequeue(id: string) {
  writeQueue((readJson<QueuedTransaction[]>(QUEUE_KEY) ?? []).filter((item) => item.id !== id));
}

export function markQueueError(id: string, error: string) {
  writeQueue((readJson<QueuedTransaction[]>(QUEUE_KEY) ?? []).map((item) => (item.id === id ? { ...item, error } : item)));
}

export function discardQueue(userId: string) {
  writeQueue((readJson<QueuedTransaction[]>(QUEUE_KEY) ?? []).filter((item) => item.userId !== userId));
}

/** True for errors caused by having no connection, not by the data. */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|ERR_INTERNET|AuthRetryableFetchError|timed? ?out/i.test(text);
}
