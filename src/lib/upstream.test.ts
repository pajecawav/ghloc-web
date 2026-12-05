import assert from "node:assert/strict";
import { test } from "node:test";
import { HTTPError } from "nitro/h3";
import { createFetch, FetchError } from "ofetch";
import { DEFAULT_RETRY_AFTER, fallbackOnUpstreamError, throwUpstreamError } from "./upstream.ts";

const NOW = Date.UTC(2026, 11, 3, 12);

const requestFailure = async (status: number, headers?: HeadersInit): Promise<FetchError> => {
	const fetcher = createFetch({
		fetch: async () => new Response("Upstream error", { status, headers }),
		defaults: { retry: 0 },
	});

	try {
		await fetcher("https://upstream.test/repo");
	} catch (error) {
		assert.ok(error instanceof FetchError);

		return error;
	}

	throw new Error("Expected upstream request to fail");
};

const mappedFailure = (error: unknown): HTTPError => {
	try {
		throwUpstreamError(error, "Repo not found");
	} catch (mapped) {
		assert.ok(mapped instanceof HTTPError);

		return mapped;
	}
};

for (const status of [404, 451]) {
	await test(`maps upstream ${status} to not found`, async () => {
		const original = await requestFailure(status);
		const error = mappedFailure(original);

		assert.equal(error.status, 404);
		assert.equal(error.statusText, "Repo not found");
	});
}

for (const status of [401, 403, 429, 500, 503]) {
	await test(`maps upstream ${status} to a retryable service failure`, async () => {
		const error = mappedFailure(await requestFailure(status));

		assert.equal(error.status, 503);
		assert.equal(new Headers(error.headers).get("retry-after"), String(DEFAULT_RETRY_AFTER));
	});
}

const retryCases: { name: string; headers: HeadersInit; expected: number }[] = [
	{ name: "delay-seconds", headers: { "retry-after": "120" }, expected: 120 },
	{ name: "zero delay", headers: { "retry-after": "0" }, expected: 0 },
	{
		name: "HTTP-date",
		headers: { "retry-after": new Date(NOW + 600_000).toUTCString() },
		expected: 600,
	},
	{
		name: "HTTP-date takes precedence over rate limit reset",
		headers: {
			"retry-after": new Date(NOW + 600_000).toUTCString(),
			"x-ratelimit-reset": String(NOW / 1000 + 1200),
		},
		expected: 600,
	},
	{ name: "caps delay-seconds", headers: { "retry-after": "7200" }, expected: 3600 },
	{
		name: "caps HTTP-date",
		headers: { "retry-after": new Date(NOW + 7_200_000).toUTCString() },
		expected: 3600,
	},
	{
		name: "GitHub reset fallback",
		headers: { "retry-after": "invalid", "x-ratelimit-reset": String(NOW / 1000 + 300) },
		expected: 300,
	},
	{
		name: "caps GitHub reset fallback",
		headers: { "x-ratelimit-reset": String(NOW / 1000 + 7200) },
		expected: 3600,
	},
	{
		name: "past HTTP-date fallback",
		headers: { "retry-after": new Date(NOW - 60_000).toUTCString() },
		expected: DEFAULT_RETRY_AFTER,
	},
	{
		name: "invalid header fallback",
		headers: { "retry-after": "invalid" },
		expected: DEFAULT_RETRY_AFTER,
	},
];

for (const { name, headers, expected } of retryCases) {
	await test(`Retry-After: ${name}`, async context => {
		context.mock.method(Date, "now", () => NOW);
		const error = mappedFailure(await requestFailure(429, headers));

		assert.equal(new Headers(error.headers).get("retry-after"), String(expected));
	});
}

await test("maps network failures to a retryable service failure", async () => {
	const fetcher = createFetch({
		fetch: async () => {
			throw new TypeError("Network unavailable");
		},
		defaults: { retry: 0 },
	});

	await assert.rejects(
		fetcher("https://upstream.test/repo").catch((error: unknown) =>
			throwUpstreamError(error, "Repo not found"),
		),
		(error: unknown) => {
			assert.ok(error instanceof HTTPError);
			assert.equal(error.status, 503);
			assert.equal(
				new Headers(error.headers).get("retry-after"),
				String(DEFAULT_RETRY_AFTER),
			);

			return true;
		},
	);
});

await test("preserves unexpected programming errors", () => {
	const error = new TypeError("Unexpected bug");

	assert.throws(
		() => throwUpstreamError(error, "Repo not found"),
		(thrown: unknown) => thrown === error,
	);
});

for (const status of [401, 403, 429, 500, 503]) {
	await test(`page metadata falls back to null on upstream ${status}`, async () => {
		const error = await requestFailure(status);
		assert.equal(fallbackOnUpstreamError(error, "Repo not found"), null);
	});
}

for (const status of [404, 451]) {
	await test(`page metadata preserves upstream ${status} as not found`, async () => {
		const error = await requestFailure(status);
		assert.throws(
			() => fallbackOnUpstreamError(error, "Repo not found"),
			(mapped: unknown) => mapped instanceof HTTPError && mapped.status === 404,
		);
	});
}

await test("page metadata falls back on a network failure", () => {
	assert.equal(
		fallbackOnUpstreamError(new FetchError("Network unavailable"), "Repo not found"),
		null,
	);
});

await test("page metadata does not hide programming errors", () => {
	const error = new TypeError("Unexpected bug");
	assert.throws(
		() => fallbackOnUpstreamError(error, "Repo not found"),
		(thrown: unknown) => thrown === error,
	);
});
