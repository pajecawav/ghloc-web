import { defineConfig } from "@pajecawav/tools";

export default defineConfig({
	lint: { typecheck: "tsgo --noEmit" },
});
