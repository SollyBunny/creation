import init from "./wasm/tile_simulation_wasm.js";
export { World, Block } from "./wasm/tile_simulation_wasm.js";

export const BLOCK_SIZE = 10;

if (typeof process !== "undefined") {
    const { readFile } = await import("node:fs/promises");
    await init({
        module_or_path: await readFile(
            new URL("./wasm/tile_simulation_wasm_bg.wasm", import.meta.url)
        )
    });
} else {
    await init();
}
