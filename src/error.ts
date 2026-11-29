import { defineErrorHandler } from "nitro";
import type { NitroErrorHandler } from "nitro/types";
import { DEFAULT_RETRY_AFTER } from "~/lib/upstream";

const escapeHtml = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

const errorHandler: NitroErrorHandler = defineErrorHandler((error, event) => {
	console.error(error);

	const status = error.status;
	const message = error.statusText ?? "Something went wrong";

	const headers = new Headers(error.headers);
	// an error is never worth caching, and Retry-After asks crawlers to come back later
	headers.set("cache-control", "no-store");
	if (status === 503 && !headers.has("retry-after")) {
		headers.set("retry-after", String(DEFAULT_RETRY_AFTER));
	}

	// badge consumers (shields.io) expect JSON from the API, not an HTML page
	if (new URL(event.req.url).pathname.startsWith("/api/")) {
		headers.set("content-type", "application/json; charset=utf-8");

		return new Response(JSON.stringify({ error: message }), { status, headers });
	}

	headers.set("content-type", "text/html; charset=utf-8");

	// error pages must not be indexed
	return new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status} | ghloc</title>
</head>
<body style="font-family: system-ui, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; margin: 0; gap: 0.5rem; background: #181a1b; color: #e5e7eb;">
<h1 style="margin: 0;">${status}</h1>
<p style="margin: 0;">${escapeHtml(message)}</p>
<a href="/" style="color: #3b82f6;">ghloc</a>
</body>
</html>`,
		{ status, headers },
	);
});

export default errorHandler;
