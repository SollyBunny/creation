// FireParticle (sprite 153) reimplementation. The five flame images are the
// original raster frames from the SWF; timing, matrices and alpha come from
// the SWF timeline (see agents/build-fire-data.mjs).

import { FIRE_FRAMES, FIRE_FRAME_COUNT } from "./fire-data.mjs";
import { PLANK_FPS } from "./plank-render.mjs";

const FRAME_MS = 1000 / PLANK_FPS;
const SPAWN_FRAMES = 5;
const PARTICLE_ALPHA = 0.6;
const FLAME_W = 75;
const FLAME_H = 130;

const images = Array.from({ length: 5 }, (_, i) => {
    const img = new Image();
    img.src = `./assets/fire/${i + 1}.png`;
    return img;
});

export class FireSystem {
    constructor() {
        this.acc = 0;
        this.particles = [];
    }

    spawn() {
        this.particles.push({
            xOffset: (Math.random() - 0.5) * 20,
            mirror: Math.random() > 0.5 ? -1 : 1,
            scaleY: 0.85 + Math.random() * 0.2,
            flame: Math.floor(Math.random() * 5),
            age: 0,
            frame: 0,
        });
    }

    /** Emit flames while the player is burning (after touching lava). */
    update(delta, burning) {
        if (burning) {
            this.acc += delta;
            const interval = FRAME_MS * SPAWN_FRAMES;
            while (this.acc >= interval) {
                this.acc -= interval;
                this.spawn();
            }
        } else {
            this.acc = 0;
        }

        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            p.age += delta;
            p.frame = Math.floor(p.age / FRAME_MS);
            if (p.frame >= FIRE_FRAME_COUNT - 1) this.particles.splice(i, 1);
        }
    }

    /** Extinguish immediately, e.g. when the player enters water. */
    clear() {
        this.particles.length = 0;
        this.acc = 0;
    }

    draw(ctx, x, y, scale = 1) {
        for (const p of this.particles) {
            const f = FIRE_FRAMES[p.frame];
            if (!f) continue;
            const img = images[p.flame];
            if (!img || !img.complete || !img.naturalWidth) continue;
            ctx.save();
            ctx.globalAlpha = PARTICLE_ALPHA * f.a;
            ctx.translate(x, y);
            ctx.scale(scale, scale);
            ctx.translate(p.xOffset, 0);
            ctx.scale(p.mirror, p.scaleY);
            ctx.transform(f.m[0], f.m[1], f.m[2], f.m[3], f.m[4], f.m[5]);
            ctx.drawImage(img, 0, 0, FLAME_W, FLAME_H);
            ctx.restore();
        }
    }
}
