import yamf from "@pajecawav/yamf/vite";
import tailwindcss from "@tailwindcss/vite";
import { rolldown } from "rolldown";
import { visualizer } from "rollup-plugin-visualizer";
import { defineConfig, type PluginOption } from "vite";

export default defineConfig({
	resolve: {
		tsconfigPaths: true,
	},
	build: {
		sourcemap: true,
	},
	define: {
		// edge cache namespace: html cached by the previous deploy must not be
		// served after this one, it links to asset hashes that no longer exist
		__EDGE_CACHE_BUILD_ID__: JSON.stringify(Date.now().toString(36)),
	},
	plugins: [
		yamf({
			nitro: {
				errorHandler: "./src/error.ts",
				compatibilityDate: "2026-08-02",
				preset: process.env.VERCEL ? "vercel" : undefined,
				tracingChannel: true,
				experimental: {
					tracingLogger: true,
				},
				cloudflare: {
					wrangler: {
						upload_source_maps: true,
						observability: {
							enabled: true,
							traces: {
								enabled: true,
								head_sampling_rate: 1,
							},
							logs: {
								enabled: true,
								head_sampling_rate: 1,
								invocation_logs: true,
							},
						},
					},
				},
			},
		}),
		tailwindcss(),
		bundledStringPlugin(),
		process.env.ANALYZE &&
			visualizer({
				open: true,
				filename: "node_modules/.cache/visualizer.html",
				gzipSize: true,
				brotliSize: true,
			}),
	],
});

function bundledStringPlugin(): PluginOption {
	return {
		name: "bundled-string",
		load: {
			filter: {
				id: /\?bundle$/,
			},
			async handler(id: string) {
				const entry = id.replace(/\?bundle$/, "");

				const bundle = await rolldown({
					input: entry,
				});

				const output = await bundle.generate({
					format: "iife",
					minify: true,
				});

				const chunk = output.output.find(o => o.type === "chunk");

				if (!chunk) {
					throw new Error("No chunk found");
				}

				return `export default ${JSON.stringify(chunk.code)}`;
			},
		},
	};
}
