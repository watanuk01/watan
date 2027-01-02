/**
 * Lightweight in-memory Stale-While-Revalidate (SWR) & in-flight deduplication cache
 * for Firestore queries.
 *
 * Benefits:
 *   1. Parallel callers requesting the same key share ONE Firestore network request.
 *   2. Returning to a previously opened module renders instantly (0ms) from memory.
 *   3. Mutations call invalidateCache(prefix) so updated data is fetched on next read.
 */

const cacheStore = new Map(); // key -> { data, ts }
const inflightStore = new Map(); // key -> Promise

/**
 * Get synchronously cached data if present (even if slightly stale) for instant UI render.
 */
export const getCachedData = (key, maxAgeMs = 5 * 60 * 1000) => {
    const entry = cacheStore.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > maxAgeMs) return null;
    return entry.data;
};

/**
 * Deduplicated cached query runner.
 * @param {string} key
 * @param {Function} fetcher
 * @param {Object} [options]
 * @param {number} [options.ttlMs=45000]  Fresh duration before background/next revalidation
 * @param {boolean} [options.force=false] Skip cache and re-fetch
 */
export const cachedQuery = async (key, fetcher, { ttlMs = 45000, force = false } = {}) => {
    const now = Date.now();
    const cached = cacheStore.get(key);

    if (!force && cached && (now - cached.ts) < ttlMs) {
        return cached.data;
    }

    if (inflightStore.has(key)) {
        return inflightStore.get(key);
    }

    const promise = (async () => {
        try {
            const data = await fetcher();
            cacheStore.set(key, { data, ts: Date.now() });
            return data;
        } finally {
            inflightStore.delete(key);
        }
    })();

    inflightStore.set(key, promise);
    return promise;
};

/**
 * Update a cached array or value directly in memory for instant optimistic reads.
 */
export const setCachedData = (key, data) => {
    cacheStore.set(key, { data, ts: Date.now() });
};

/**
 * Invalidate all cache entries matching a prefix (or list of prefixes).
 */
export const invalidateCache = (...prefixes) => {
    const list = prefixes.flat().filter(Boolean);
    if (list.length === 0) return;
    for (const key of cacheStore.keys()) {
        if (list.some(p => key === p || key.startsWith(`${p}:`))) {
            cacheStore.delete(key);
        }
    }
};

export const clearAllQueryCache = () => {
    cacheStore.clear();
    inflightStore.clear();
};
