// TilePoofGraphic (SWF sprite 52) reimplementation. The 30 raster frames are
// the original frames exported from the decompiled assets.swf, with each
// frame's matrix/colour transform already baked in. The AS that spawns it
// (§^E§/§4,§.as §!!§) centres it on the changed tile; its frame script removes
// it as frame 30 begins, so frames 1-29 are visible.

import { PLANK_FPS } from "./plank-render.mjs";

export const POOF_FRAME_MS = 1000 / PLANK_FPS;
export const POOF_FRAME_COUNT = 29;
const LOADED_FRAME_COUNT = 30;

// FFDec's preview offset is the sprite's centre — the poof is anchored there.
const PNG_W = 44;
const PNG_H = 39;
const OFFSET_X = -21.6;
const OFFSET_Y = -19.5;
const MAX_POOFS = 128;

const images = Array.from({ length: LOADED_FRAME_COUNT }, (_, i) => {
    const img = new Image();
    img.src = `./assets/poof/${i + 1}.png`;
    return img;
});

function wrap(value, size) {
    return ((value % size) + size) % size;
}

/** Shortest signed distance across a looping world axis. */
function wrappedDelta(delta, size) {
    const half = Math.floor(size / 2);
    return wrap(delta + half, size) - half;
}

export class PoofSystem {
    constructor() {
        this.poofs = [];
    }

    /** Spawn at a painted/erased tile centre. Coordinates are world blocks
     * (the cell's top-left corner). */
    spawn(playerX, playerY, tileX, tileY, worldWidth, worldHeight) {
        // The original wraps the poof around the camera so it appears on the
        // near side of a looping world edge.
        const x = playerX + wrappedDelta(tileX + 0.5 - playerX, worldWidth);
        const y = playerY + wrappedDelta(tileY + 0.5 - playerY, worldHeight);
        this.poofs.push({ x, y, age: 0 });
        if (this.poofs.length > MAX_POOFS) this.poofs.shift();
    }

    update(delta) {
        for (let i = this.poofs.length - 1; i >= 0; i--) {
            const poof = this.poofs[i];
            poof.age += delta;
            if (poof.age >= POOF_FRAME_MS * POOF_FRAME_COUNT) this.poofs.splice(i, 1);
        }
    }

    /** Draw in the effects layer, before the zap that accompanies it. */
    draw(ctx, toScreen) {
        for (const poof of this.poofs) {
            const frame = Math.min(Math.floor(poof.age / POOF_FRAME_MS), POOF_FRAME_COUNT - 1);
            const img = images[frame];
            if (!img?.complete || !img.naturalWidth) continue;
            const p = toScreen(poof.x, poof.y);
            ctx.drawImage(img, p.x + OFFSET_X, p.y + OFFSET_Y, PNG_W, PNG_H);
        }
    }

    clear() {
        this.poofs.length = 0;
    }
}
