/**
 * Client-side TTL + in-flight deduplication + tag-based invalidation cache
 * for Vite/React SPA (client equivalent of Next.js revalidateTag).
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
  tags: string[];
}

const cacheStore = new Map<string, CacheEntry<unknown>>();
const inFlightStore = new Map<string, Promise<unknown>>();
const focusCooldownMap = new Map<string, number>();

export interface CachedFetchOptions {
  /** Time-to-live in milliseconds (default: 60_000 ms) */
  ttlMs?: number;
  /** Semantic tags for targeted invalidation via revalidateCacheTag */
  tags?: string[];
  /** Force bypass cached value and fetch fresh data */
  forceRefresh?: boolean;
}

/**
 * Fetches data with:
 * 1. Fresh TTL cache hit (avoids redundant network round-trips across route/tab switches)
 * 2. In-flight Promise deduplication (collapses concurrent identical calls into 1 query)
 * 3. Tag-based invalidation support (`revalidateCacheTag`)
 */
export async function cachedFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: CachedFetchOptions = {}
): Promise<T> {
  const { ttlMs = 60_000, tags = [], forceRefresh = false } = options;
  const now = Date.now();

  if (!forceRefresh) {
    const existing = cacheStore.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.data as T;
    }

    const pending = inFlightStore.get(key);
    if (pending) {
      return pending as Promise<T>;
    }
  }

  const promise = (async () => {
    try {
      const data = await fetcher();
      cacheStore.set(key, {
        data,
        expiresAt: Date.now() + ttlMs,
        tags,
      });
      return data;
    } finally {
      inFlightStore.delete(key);
    }
  })();

  inFlightStore.set(key, promise);
  return promise;
}

/**
 * Invalidates all cached entries tagged with `tag` (equivalent to Next.js revalidateTag).
 */
export function revalidateCacheTag(tag: string): void {
  for (const [key, entry] of cacheStore.entries()) {
    if (entry.tags.includes(tag)) {
      cacheStore.delete(key);
    }
  }
}

/**
 * Invalidates all cached entries whose key starts with `prefix`.
 */
export function revalidateCachePrefix(prefix: string): void {
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}

/**
 * Clears the entire query cache (e.g., on sign-out).
 */
export function clearQueryCache(): void {
  cacheStore.clear();
  inFlightStore.clear();
  focusCooldownMap.clear();
}

/**
 * Prevents redundant Supabase refetches on rapid window focus / tab switching.
 * Returns true if at least `cooldownMs` has elapsed since the last allowed trigger for `key`.
 */
export function shouldRunFocusRefetch(key: string, cooldownMs = 30_000): boolean {
  const now = Date.now();
  const last = focusCooldownMap.get(key) || 0;
  if (now - last < cooldownMs) {
    return false;
  }
  focusCooldownMap.set(key, now);
  return true;
}

/**
 * Marks a focus cooldown key as recently refreshed (e.g., right after initial mount load).
 */
export function markRefreshedNow(key: string): void {
  focusCooldownMap.set(key, Date.now());
}
