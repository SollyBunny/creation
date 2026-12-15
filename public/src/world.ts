import init, { initThreadPool } from "./wasm/tile_simulation_wasm.js";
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

const threads = navigator.hardwareConcurrency || 4;
await initThreadPool(threads);
