import { HTTPError } from "nitro/h3";
import { FetchError } from "ofetch";

/** How long clients should wait before retrying when upstream gave no hint. */
export const DEFAULT_RETRY_AFTER = 60;

const MAX_RETRY_AFTER = 60 * 60;

const NOT_FOUND_STATUSES = new Set([404, 451]);

/** Page metadata is optional: keep rendering on outages, but preserve real 404s. */
export function fallbackOnUpstreamError(error: unknown, notFoundText: string): null {
	if (!(error instanceof FetchError) || NOT_FOUND_STATUSES.has(error.statusCode ?? 0)) {
		throwUpstreamError(error, notFoundText);
	}

	return null;
}

const retryAfterFrom = (response: Response | undefined): number => {
	const now = Date.now();
	const retryAfter = response?.headers.get("retry-after");

	if (retryAfter) {
		const seconds = /^\d+$/.test(retryAfter)
			? Number(retryAfter)
			: Math.ceil((Date.parse(retryAfter) - now) / 1000);

		if (Number.isFinite(seconds) && seconds >= 0) {
			return Math.min(seconds, MAX_RETRY_AFTER);
		}
	}

	const resetAt = Number(response?.headers.get("x-ratelimit-reset")) * 1000;

	if (Number.isFinite(resetAt) && resetAt > now) {
		return Math.min(Math.ceil((resetAt - now) / 1000), MAX_RETRY_AFTER);
	}

	return DEFAULT_RETRY_AFTER;
};

/**
 * Re-throws a failed upstream request (GitHub, ghloc API) as the error a client
 * should see:
 *
 * - upstream says the thing does not exist (404, taken down) → 404
 * - anything else (rate limit, 5xx, network) → 503 + Retry-After, so that
 *   crawlers retry instead of dropping the page
 */
export function throwUpstreamError(error: unknown, notFoundText: string): never {
	if (!(error instanceof FetchError)) {
		throw error;
	}

	const { response } = error;
	const status = error.statusCode;

	if (response && status !== undefined && NOT_FOUND_STATUSES.has(status)) {
		throw new HTTPError({ status: 404, statusText: notFoundText, cause: error });
	}

	throw new HTTPError({
		status: 503,
		statusText: "Upstream is unavailable",
		headers: { "retry-after": String(retryAfterFrom(response)) },
		cause: error,
	});
}
