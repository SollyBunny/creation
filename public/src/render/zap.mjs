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

const MAX_ZAPS = 128;

const images = Array.from({ length: LOADED_FRAME_COUNT }, (_, i) => {
    const img = new Image();
    img.src = `./assets/zap/${i + 1}.png`;
    return img;
});

export class ZapSystem {
    constructor() {
        this.zaps = [];
    }

    spawn(x, y) {
        this.zaps.push({ x, y, age: 0 });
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
    draw(ctx, player, toScreen) {
        for (const zap of this.zaps) {
            const frame = Math.min(Math.floor(zap.age / ZAP_FRAME_MS), ZAP_FRAME_COUNT - 1);
            const img = images[frame];
            if (!img?.complete || !img.naturalWidth) continue;
            const origin = toScreen(
                player.x + player.zapOrigin.x,
                player.y + player.zapOrigin.y
            );
            const dest = toScreen(
                zap.x + 0.5,
                zap.y + 0.5
            );
            const dx = dest.x - origin.x;
            const dy = dest.y - origin.y;
            const distance = Math.hypot(dx, dy);
            if (distance < BLOCK_SIZE) continue;
            const angle = Math.atan2(dy, dx);
            const width = distance;

            ctx.save();
            ctx.translate(origin.x, origin.y);
            ctx.rotate(angle);
            ctx.scale(width / ZAP_W, 1);
            ctx.drawImage(img, ZAP_PNG_X, ZAP_PNG_Y);
            ctx.restore();
        }
    }

    clear() {
        this.zaps.length = 0;
    }
}
