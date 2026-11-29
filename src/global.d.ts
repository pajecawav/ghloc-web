declare module "*?bundle" {
	const content: string;
	export default content;
}

/** Replaced at build time by vite.config.ts; names the edge cache namespace of this build. */
declare const __EDGE_CACHE_BUILD_ID__: string;

interface CacheStorage {
	/** Cloudflare Workers only: the cache of the data center the Worker runs in. */
	default: Cache;
}
