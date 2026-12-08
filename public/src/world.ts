import init, { World as WasmWorld, Block as WasmBlock } from "./wasm/tile_simulation_wasm.js"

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

export const World = WasmWorld;
export const Block = WasmBlock;
