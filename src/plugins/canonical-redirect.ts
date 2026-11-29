import { definePlugin } from "nitro";
import { defineMiddleware } from "nitro/h3";
import { getCanonicalRedirect } from "~/lib/canonical-url";

const canonicalRedirect = defineMiddleware((event, next) => {
	const location = getCanonicalRedirect(new URL(event.req.url));

	if (!location) {
		return next();
	}

	// 308 keeps the method and the body for the rare request that is not a GET
	const status = event.req.method === "GET" || event.req.method === "HEAD" ? 301 : 308;

	return new Response(null, { status, headers: { location } });
});

export default definePlugin(nitroApp => {
	if (nitroApp.h3) {
		// in front of everything, so neither the cache nor a render ever sees a non-canonical url
		nitroApp.h3["~middleware"].unshift(canonicalRedirect);
	}
});
