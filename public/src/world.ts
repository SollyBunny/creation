import Worker from "web-worker";
import { wrap } from "./math.ts";
import { type Vec2 } from "./types.ts";

export { Block } from "./wasm/tile_simulation_wasm.js";

import { type WorldWorkerReq, type WorldWorkerRes } from "./world-worker-types.ts";

const worker = new Worker(new URL("./world.worker.ts", import.meta.url), { type: "module" });
worker.onerror = console.error;
worker.onmessageerror = console.error;
function workerSend(msg: WorldWorkerReq) {
    console.log("send", msg)
    worker.postMessage(msg);
}

const worldMap: Map<number, WeakRef<World>> = new Map();
function worldMapClean() {
    for (const [id, ref] of worldMap.entries()) {
        if (ref.deref()) continue;
        // console.log("deleting", id)
        // workerSend({ $case: "delete", id });
        // worldMap.delete(id);
    }
}
const worldMapCleanupRegistry = new FinalizationRegistry<number>(worldMapClean);

worker.onmessage = (msg) => {
    console.log(msg.data);
    const data = msg.data as WorldWorkerRes;
    const world = worldMap.get(data.id)?.deref();
    if (!world) {
        worldMapClean();
        return;
    }
    world.webworkerDone(data.data);
}

export class World {
    private static idCounter = 0;
    private id = World.idCounter++;
	data: Uint8Array;
	height: number;
	width: number;
	private pendingBlocks: (Vec2 & { block: number })[] = [];
	modified = 0;
	private workerWorking = false;
	constructor(width: number, height: number, data?: Uint8Array) {
		this.width = width;
		this.height = height;
		this.data = data || new Uint8Array(this.width * this.height);

		workerSend({ $case: "new", id: this.id, width, height, data: this.data });

        worldMapCleanupRegistry.register(this, this.id);
        worldMapClean();
        worldMap.set(this.id, new WeakRef(this));
    }

	private oob(x: number, y: number) {
		return x < 0 || x >= this.width || y < 0 || y >= this.height;
	}
	private index(x: number, y: number) {
		return y * this.width + x;
	}
	getWrapped(x: number, y: number) {
		x = wrap(x, this.width);
		y = wrap(y, this.height);
		return this.data[this.index(x, y)];
	}
	get(x: number, y: number) {
		if (this.oob(x, y)) return 0;
		return this.data[this.index(x, y)];
	}
	place(x: number, y: number, block: number) {
		if (this.oob(x, y)) return;
		this.data[this.index(x, y)] = block;
		this.pendingBlocks.push({ x, y, block });
		this.modified = (this.modified + 1) % 255;
	}
    step() {
        console.log(this.workerWorking)
		if (this.workerWorking) return;
		this.workerWorking = true;
        workerSend({ $case: "step", id: this.id, blocks: this.pendingBlocks });
		this.pendingBlocks.length = 0;
    }
    webworkerDone(data: Uint8Array) {
        this.workerWorking = false;
        this.data = data;
        // Reapply in flight changes
        for (const { x, y, block } of this.pendingBlocks)
            this.data[this.index(x, y)] = block;
        this.modified = (this.modified + 1) % 255;
	}
}
