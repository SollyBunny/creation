// ZapAnimGraphic (SWF sprite 55) reimplementation. The three raster frames are
// the original frames exported from the decompiled assets.swf; they already
// contain the per-frame matrix/colour transform baked in. The AS that spawns it
// (§^E§/§4,§.as §!!§) stretches the clip from the player's nail head to the
// changed tile, rotates it to face that tile, and plays the timeline once.

import { BLOCK_SIZE } from "../world.mjs";
import { PLANK_FPS } from "./plank-render.mjs";

export const ZAP_FRAME_MS = 1000 / PLANK_FPS;
// The frame script is registered on frame 3 (addFrameScript(2, ...)) and
// immediately removes the clip, so only the first two frames are ever seen.
export const ZAP_FRAME_COUNT = 2;
const LOADED_FRAME_COUNT = 3;

// The beam bitmap is 289×15 and sits at (-2, -7) in sprite-55 coordinates.
// FFDec's exported PNGs shift it by (+2.95, +7) for the preview, so undo that
// offset to put the beam centre back on the player-to-tile line.
const ZAP_W = 289;
const ZAP_PNG_X = -2.95;
const ZAP_PNG_Y = -7;

// The exported bitmap's leading edge renders ~5 px short of the Flash frame
// when the beam points right; leftward beams line up without this nudge.
const RIGHTWARD_NUDGE = 10 / BLOCK_SIZE;

const MAX_ZAPS = 128;

const images = Array.from({ length: LOADED_FRAME_COUNT }, (_, i) => {
    const img = new Image();
    img.src = `./assets/zap/${i + 1}.png`;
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

export class ZapSystem {
    constructor() {
        this.zaps = [];
    }

    /** Spawn one beam from the player's nail head to a painted/erased tile.
     * Tile coordinates are world blocks (the cell's top-left corner). */
    spawn(player, tileX, tileY, worldWidth, worldHeight) {
        // §2C§() returns the nail marker in map/screen space; renderPlayer
        // caches its pixel offset from the player's anchor each frame.
        let originX = player.x + player.zapOrigin.x / BLOCK_SIZE;
        const originY = player.y + player.zapOrigin.y / BLOCK_SIZE;
        // The original centres the poof in the tile: tileIndex * 10 + 5.
        if (wrappedDelta(tileX + 0.5 - originX, worldWidth) > 0) {
            originX += RIGHTWARD_NUDGE;
        }
        const dx = wrappedDelta(tileX + 0.5 - originX, worldWidth);
        const dy = wrappedDelta(tileY + 0.5 - originY, worldHeight);
        const distance = Math.hypot(dx, dy);
        if (distance < 1e-3) return;

        this.zaps.push({
            originX,
            originY,
            angle: Math.atan2(dy, dx),
            width: distance * BLOCK_SIZE,
            age: 0,
        });
        if (this.zaps.length > MAX_ZAPS) this.zaps.shift();
    }

    update(delta) {
        for (let i = this.zaps.length - 1; i >= 0; i--) {
            const zap = this.zaps[i];
            zap.age += delta;
            if (zap.age >= ZAP_FRAME_MS * ZAP_FRAME_COUNT) this.zaps.splice(i, 1);
        }
    }

    /** Draw after the player: the original effects layer is added last. */
    draw(ctx, toScreen) {
        for (const zap of this.zaps) {
            const frame = Math.min(Math.floor(zap.age / ZAP_FRAME_MS), ZAP_FRAME_COUNT - 1);
            const img = images[frame];
            if (!img?.complete || !img.naturalWidth) continue;

            const origin = toScreen(zap.originX, zap.originY);
            ctx.save();
            ctx.translate(origin.x, origin.y);
            ctx.rotate(zap.angle);
            // Flash's width setter scales the whole clip horizontally; the
            // bitmap's -2 px offset scales with it, the -7 px one does not.
            ctx.scale(zap.width / ZAP_W, 1);
            ctx.drawImage(img, ZAP_PNG_X, ZAP_PNG_Y);
            ctx.restore();
        }
    }

    clear() {
        this.zaps.length = 0;
    }
}
