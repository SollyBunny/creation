import "./node-wasm-shim.ts";
import init, { main } from "./wasm/tile_simulation_wasm.js";
export { Block, World } from "./wasm/tile_simulation_wasm.js";

if (typeof process !== "undefined") {
	const { readFile } = await import("node:fs/promises");
	await init({
		module_or_path: await readFile(
			new URL("./wasm/tile_simulation_wasm_bg.wasm", import.meta.url),
		),
	});
} else {
	await init();
}

// `main` starts the rayon pool used by `World.step()`. It must finish before
// any step is issued, otherwise the worker hand-off never completes.
await main();
