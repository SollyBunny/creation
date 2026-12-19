import init, { World } from "./wasm/tile_simulation_wasm.js";
import { type WorldWorkerReq, type WorldWorkerRes } from "./world-worker-types.ts";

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

const worlds: Map<number, World> = new Map();

onerror = console.error;
onmessageerror = console.error;

onmessage = (event) => {
    const data = event.data as WorldWorkerReq;
    let world: World | undefined;
    console.log("recv", data);
    switch (data.$case) {
        case "new":
            world = new World(data.width, data.height, data.data);
            worlds.set(data.id, world);
            break;
        case "step": {
            console.log(worlds)
            world = worlds.get(data.id);
            if (!world) throw new Error(`No world for id ${data.id}`);
            for (const { x, y, block } of data.blocks) {
                world.place(x, y, block);
            }
            world.step();
            break;
        }
        case "delete": {
            worlds.delete(data.id);
            return;
        }

    }
    self.postMessage({
        id: data.id,
        data: world.data
    } satisfies WorldWorkerRes);
};
