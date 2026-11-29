const CANONICAL_ORIGIN = "https://ghloc.dev";

const PRODUCTION_HOSTS = new Set(["ghloc.dev", "www.ghloc.dev"]);

/**
 * Target of the permanent redirect to the canonical origin, for production
 * requests that came in over plain http or through www.
 *
 * Null when there is nothing to redirect: the url is canonical already or does
 * not target production at all (localhost, preview deployments).
 */
export const getCanonicalRedirect = (url: URL): string | null => {
	if (url.port || !PRODUCTION_HOSTS.has(url.hostname)) {
		return null;
	}

	if (url.origin === CANONICAL_ORIGIN) {
		return null;
	}

	// the pathname keeps the wire encoding of the request, nothing is re-encoded
	return CANONICAL_ORIGIN + url.pathname + url.search;
};
