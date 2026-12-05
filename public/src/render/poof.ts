// TilePoofGraphic (SWF sprite 52) reimplementation. The 30 raster frames are
// the original frames exported from the decompiled assets.swf, with each
// frame's matrix/colour transform already baked in. The AS that spawns it
// (§^E§/§4,§.as §!!§) centres it on the changed tile; its frame script removes
// it as frame 30 begins, so frames 1-29 are visible.

import { type ToScreen, type Vec2 } from "../types.ts";
import { BLOCK_SIZE } from "../world.ts";
import { PLANK_FPS } from "./plank-render.mjs";

export const POOF_FRAME_MS = 1000 / PLANK_FPS;
export const POOF_FRAME_COUNT = 29;
const LOADED_FRAME_COUNT = 30;

// FFDec's preview offset is the sprite's centre — the poof is anchored there.
const PNG_W = 44;
const PNG_H = 39;
const PNG_SIZE = 10;
const MAX_POOFS = 128;

const images = Array.from({ length: LOADED_FRAME_COUNT }, (_, i) => {
    const img = new Image();
    img.src = `./assets/poof/${i + 1}.png`;
    return img;
});

export class PoofSystem {
    poofs: (Vec2 & { age: number })[] = [];

    /** Spawn at a painted/erased tile centre. Coordinates are world blocks
     * (the cell's top-left corner). */
    spawn(x: number, y: number) {
        this.poofs.push({ x, y, age: 0 });
        if (this.poofs.length > MAX_POOFS) this.poofs.shift();
    }

    update(dt: number) {
        for (let i = this.poofs.length - 1; i >= 0; i--) {
            const poof = this.poofs[i];
            poof.age += dt;
            if (poof.age >= POOF_FRAME_MS * POOF_FRAME_COUNT) this.poofs.splice(i, 1);
        }
    }

    /** Draw in the effects layer, before the zap that accompanies it. */
    draw(ctx: CanvasRenderingContext2D, toScreen: ToScreen) {
        const scale = BLOCK_SIZE / PNG_SIZE;
        for (const poof of this.poofs) {
            const frame = Math.min(Math.floor(poof.age / POOF_FRAME_MS), POOF_FRAME_COUNT - 1);
            const img = images[frame];
            if (!img?.complete || !img.naturalWidth) continue;
            const p = toScreen(poof.x + 0.51, poof.y + 0.71);
            ctx.drawImage(img, p.x - (PNG_W / 2 * scale), p.y - (PNG_W / 2 * scale), PNG_W * scale, PNG_H * scale);
        }
    }

    clear() {
        this.poofs.length = 0;
    }
}
