// FireParticle (sprite 153) reimplementation. The five flame images are the
// original raster frames from the SWF; timing, matrices and alpha come from
// the SWF timeline (see agents/build-fire-data.mjs).

import { FIRE_FRAMES, FIRE_FRAME_COUNT } from "./fire-data.ts";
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
    acc = 0
    particles: {
        xOffset: number,
        mirror: number,
        scaleY: number,
        flame: number,
        age: number,
        frame: number,
    }[] = [];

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

    update(dt: number, burning: boolean) {
        if (burning) {
            this.acc += dt;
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
            p.age += dt;
            p.frame = Math.floor(p.age / FRAME_MS);
            if (p.frame >= FIRE_FRAME_COUNT - 1) this.particles.splice(i, 1);
        }
    }

    clear() {
        this.acc = 0;
    }

    draw(ctx: CanvasRenderingContext2D, x: number, y: number, height: number) {
        const scale = height / FLAME_H * 1.8;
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
