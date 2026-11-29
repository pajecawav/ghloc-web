import { definePlugin } from "nitro";
import { defineMiddleware, HTTPError } from "nitro/h3";
import { getCanonicalRedirect } from "~/lib/canonical-url";

/**
 * Edge cache for whatever a handler declares cacheable
 * (`Cache-Control: public, max-age=…`): SSR'd pages and og-images.
 *
 * Cloudflare does not cache what a Worker renders, so without this every
 * request was a full render, a round trip to the GitHub API included. The
 * Cache API has no notion of stale directives, so the policy a handler sends
 * is replayed here:
 *
 * - younger than `max-age` → served from the cache
 * - older → rendered again; if that render fails with a 5xx and the entry is
 *   still within `stale-while-revalidate`, the stale copy is served instead
 *
 * 4xx answers are never cached and never masked by a stale copy.
 */

/** Tags an entry inside the cache; stripped before a cached response is served. */
const ENTRY_HEADER = "x-ghloc-edge-cache-entry";

/** HIT | STALE | MISS on every response that went through the cache. */
const STATUS_HEADER = "x-ghloc-cache";

/** Cache keys are urls. This origin is never requested, it only namespaces them. */
const KEY_ORIGIN = "https://edge-cache.ghloc.dev";

interface Cacheability {
	maxAge: number;
	/** for how long past max-age the entry may stand in for a failed render */
	staleWhileRevalidate: number;
	/** the directive the handler sent, replayed on cached responses */
	cacheControl: string;
}

interface Entry extends Cacheability {
	storedAt: number;
}

interface Cached {
	response: Response;
	entry: Entry;
	/** seconds since the entry was stored */
	age: number;
}

const seconds = (value: string | undefined): number => {
	const parsed = Number(value);

	return value && Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

/** What a response allows, or null when it must not be cached at all. */
const cacheabilityOf = (response: Response): Cacheability | null => {
	const cacheControl = response.headers.get("cache-control");

	if (!cacheControl || response.headers.has("set-cookie") || response.headers.has("vary")) {
		return null;
	}

	const directives = Object.fromEntries(
		cacheControl.split(",").map(directive => {
			const [name, ...value] = directive.trim().split("=");

			return [name.toLowerCase(), value.join("=").trim()];
		}),
	);

	const forbidden = ["no-store", "no-cache", "private"].some(name => name in directives);
	const maxAge = seconds(directives["max-age"]);

	if (!("public" in directives) || forbidden || !maxAge) {
		return null;
	}

	return {
		maxAge,
		staleWhileRevalidate: seconds(directives["stale-while-revalidate"]),
		cacheControl,
	};
};

const readEntry = async (cache: Cache, key: Request): Promise<Cached | null> => {
	try {
		const response = await cache.match(key);
		const entry = response
			? (JSON.parse(response.headers.get(ENTRY_HEADER) ?? "null") as Entry | null)
			: null;

		if (!response || !entry) {
			return null;
		}

		const age = (Date.now() - entry.storedAt) / 1000;

		// past this point the entry is of no use, not even as a fallback
		return age < entry.maxAge + entry.staleWhileRevalidate ? { response, entry, age } : null;
	} catch (error) {
		// a broken cache read must not take the page down with it
		console.error("edge cache: read failed", error);

		return null;
	}
};

const serve = ({ response, entry, age }: Cached, state: "HIT" | "STALE"): Response => {
	const headers = new Headers(response.headers);
	headers.delete(ENTRY_HEADER);
	// timings of the render that once produced the entry say nothing about this response
	headers.delete("server-timing");
	headers.set("cache-control", entry.cacheControl);
	headers.set("age", String(Math.floor(age)));
	headers.set(STATUS_HEADER, state);

	// headers of a response that comes out of the cache are immutable
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
};

const store = async (
	cache: Cache,
	key: Request,
	response: Response,
	cacheability: Cacheability,
) => {
	const [clientBody, storedBody] = response.body?.tee() ?? [null, null];
	// the Cache API ignores the stale directives, so the entry is kept for as
	// long as it may be of use and freshness is decided by `storedAt`
	const storedHeaders = new Headers(response.headers);
	storedHeaders.set(
		"cache-control",
		`public, max-age=${cacheability.maxAge + cacheability.staleWhileRevalidate}`,
	);
	storedHeaders.set(ENTRY_HEADER, JSON.stringify({ ...cacheability, storedAt: Date.now() }));

	try {
		await cache.put(
			key,
			new Response(storedBody, { status: response.status, headers: storedHeaders }),
		);
	} catch (error) {
		console.error("edge cache: write failed", error);
	}

	const clientHeaders = new Headers(response.headers);
	clientHeaders.set(STATUS_HEADER, "MISS");

	return new Response(clientBody, {
		status: response.status,
		statusText: response.statusText,
		headers: clientHeaders,
	});
};

const edgeCache = defineMiddleware(async (event, next) => {
	// the Cache API exists on Cloudflare only; anywhere else there is nothing to cache in
	if (!("caches" in globalThis) || event.req.method !== "GET") {
		return next();
	}

	const url = new URL(event.req.url);

	// http and www are answered with a redirect, and a response that may depend
	// on who is asking is never shared
	if (
		getCanonicalRedirect(url) ||
		event.req.headers.has("cookie") ||
		event.req.headers.has("authorization")
	) {
		return next();
	}

	// namespaced per build: a new deploy must not serve html that still links
	// to the hashed assets of the previous one
	const path = `/${__EDGE_CACHE_BUILD_ID__}${url.pathname}`;
	const key = new Request(KEY_ORIGIN + path + url.search);
	const cache = caches.default;
	const cached = await readEntry(cache, key);

	if (cached && cached.age < cached.entry.maxAge) {
		return serve(cached, "HIT");
	}

	let result: unknown;

	try {
		result = await next();
	} catch (error) {
		// a 4xx is a definite answer (the repo is gone), not a failure to paper over
		if (cached && !(HTTPError.isError(error) && error.status < 500)) {
			return serve(cached, "STALE");
		}

		throw error;
	}

	if (!(result instanceof Response)) {
		return result;
	}

	if (result.status >= 500) {
		return cached ? serve(cached, "STALE") : result;
	}

	const cacheability = result.status === 200 ? cacheabilityOf(result) : null;

	return cacheability ? store(cache, key, result, cacheability) : result;
});

export default definePlugin(nitroApp => {
	if (nitroApp.h3) {
		nitroApp.h3["~middleware"].push(edgeCache);
	}
});
