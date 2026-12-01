/**
 * Client-side TTL + Stale-While-Revalidate (SWR) + in-flight deduplication
 * + tag-based invalidation cache for instant SPA navigation.
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
  staleUntil: number;
  tags: string[];
}

export interface CachedAuthSnapshot {
  userId: string;
  email: string;
  role: string;
  permissions: string[];
  isClub: boolean;
  isPatient: boolean;
  blocked: boolean;
  verifiedAt: number;
}

const cacheStore = new Map<string, CacheEntry<unknown>>();
const inFlightStore = new Map<string, Promise<unknown>>();
const focusCooldownMap = new Map<string, number>();
let authSnapshot: CachedAuthSnapshot | null = null;

export interface CachedFetchOptions {
  /** Fresh time-to-live in milliseconds (default: 45_000 ms) */
  ttlMs?: number;
  /** Maximum age in ms to serve stale data while revalidating in background (default: ttlMs) */
  staleMs?: number;
  /** Semantic tags for targeted invalidation via revalidateCacheTag */
  tags?: string[];
  /** Force bypass cached value and fetch fresh data */
  forceRefresh?: boolean;
}

/**
 * Synchronously reads a cached value if still within its fresh or stale window.
 */
export function getCachedValue<T>(key: string, allowStale = true): { data: T; isStale: boolean } | null {
  const existing = cacheStore.get(key);
  if (!existing) return null;
  const now = Date.now();
  if (existing.expiresAt > now) {
    return { data: existing.data as T, isStale: false };
  }
  if (allowStale && existing.staleUntil > now) {
    return { data: existing.data as T, isStale: true };
  }
  return null;
}

/**
 * Writes an entry directly into cache (useful for pre-seeding after login or mutations).
 */
export function setCachedValue<T>(
  key: string,
  data: T,
  ttlMs = 45_000,
  tags: string[] = [],
  staleMs = Math.max(ttlMs, 300_000)
): void {
  const now = Date.now();
  cacheStore.set(key, {
    data,
    expiresAt: now + ttlMs,
    staleUntil: now + staleMs,
    tags,
  });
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
  const { ttlMs = 60_000, staleMs = ttlMs, tags = [], forceRefresh = false } = options;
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
      const settledAt = Date.now();
      cacheStore.set(key, {
        data,
        expiresAt: settledAt + ttlMs,
        staleUntil: settledAt + Math.max(ttlMs, staleMs),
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
 * Stale-While-Revalidate fetcher:
 * Returns cached data immediately (even if stale within `staleMs`) while silently
 * refreshing in the background and invoking `onRevalidate` when fresh data arrives.
 */
export async function cachedFetchSWR<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: CachedFetchOptions & {
    onRevalidate?: (freshData: T) => void;
  } = {}
): Promise<{ data: T; fromCache: boolean; isStale: boolean }> {
  const {
    ttlMs = 30_000,
    staleMs = 300_000,
    tags = [],
    forceRefresh = false,
    onRevalidate,
  } = options;

  if (!forceRefresh) {
    const cached = getCachedValue<T>(key, true);
    if (cached) {
      if (cached.isStale) {
        void cachedFetch(key, fetcher, { ttlMs, staleMs, tags, forceRefresh: true })
          .then((fresh) => {
            onRevalidate?.(fresh);
          })
          .catch(() => {});
      }
      return { data: cached.data, fromCache: true, isStale: cached.isStale };
    }
  }

  const fresh = await cachedFetch(key, fetcher, { ttlMs, staleMs, tags, forceRefresh });
  return { data: fresh, fromCache: false, isStale: false };
}

/**
 * Invalidates all cached entries tagged with `tag` (equivalent to Next.js revalidateTag).
 */
export function revalidateCacheTag(tag: string): void {
  if (tag === 'auth_guard' || tag === 'team_profiles') {
    authSnapshot = null;
  }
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
  if (prefix.startsWith('auth_guard')) {
    authSnapshot = null;
  }
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}

/**
 * Clears the entire query cache (e.g., on sign-out / fresh sign-in).
 */
export function clearQueryCache(): void {
  authSnapshot = null;
  cacheStore.clear();
  inFlightStore.clear();
  focusCooldownMap.clear();
}

export function setCachedAuthSnapshot(snapshot: CachedAuthSnapshot | null): void {
  authSnapshot = snapshot;
}

export function getCachedAuthSnapshot(maxAgeMs = 180_000): CachedAuthSnapshot | null {
  if (!authSnapshot) return null;
  if (Date.now() - authSnapshot.verifiedAt > maxAgeMs) {
    return null;
  }
  return authSnapshot;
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
