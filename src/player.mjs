// Player state, physics and input. All coordinates are in blocks.
import { FireSystem } from "./render/fire.mjs";
import { ART_HEIGHT, renderPlayer } from "./render/player.mjs";
import { BLOCK_SIZE, Blocks, Collision, collisionOf } from "./world.mjs";

export const GROUND_Y = 32;
const WALK_SPEED = 15; // blocks per second
const JUMP_SPEED = -31;
const GRAVITY = 90;
const FAST_FALL = 180;
const WALK_GRACE_MS = 50;
const BURN_MS = 5000; // how long the player stays on fire after touching lava

// The body reaches two blocks out to either side of the player's centre.
const BODY_HALF_WIDTH = 1.5;
const MAX_STEP = 0.25; // sweep in small steps so walls can't be tunnelled through
const LIFT_RATE = 30;  // blocks per second when rising out of a solid block
const EPS = 1e-6;

const CONTROL_KEYS = new Set([
    "a", "d", "w", "s", " ", "arrowleft", "arrowright", "arrowup", "arrowdown",
]);

function wrap(value, size) {
    return ((value % size) + size) % size;
}

export class Player {
    constructor(name) {
        this.name = name;
        this.x = 0;
        this.y = 16; // start in open space, clear of the wrapped roof
        this.height = 7;
        this.walking = false;
        this.jumping = false;
        this.flipped = false;

        this.vy = 0;
        this.onGround = false;
        this.walkGrace = 0;
        this.keys = new Set();
        this.fire = new FireSystem();
        this.inFluid = false;
        this.burnRemaining = 0;

        window.addEventListener("keydown", (event) => {
            const key = event.key.toLowerCase();
            if (CONTROL_KEYS.has(key)) event.preventDefault();
            if ((key === "w" || key === " " || key === "arrowup")
                && (this.onGround || this.inFluid) && !event.repeat) {
                this.vy = JUMP_SPEED;
                this.onGround = false;
            }
            this.keys.add(key);
        });
        window.addEventListener("keyup", (event) => this.keys.delete(event.key.toLowerCase()));
        window.addEventListener("blur", () => this.keys.clear());
    }

    get burning() {
        return this.burnRemaining > 0;
    }

    /** Holding down lets the player drop through metal platforms. */
    get dropping() {
        return this.keys.has("s") || this.keys.has("arrowdown");
    }

    get columns() {
        const from = Math.floor(this.x - BODY_HALF_WIDTH + EPS);
        const to = Math.floor(this.x + BODY_HALF_WIDTH - EPS);
        return [from, to];
    }

    /** Every block the player's body currently overlaps. */
    *bodyBlocks(world, x = this.x, y = this.y) {
        const from = Math.floor(x - BODY_HALF_WIDTH + EPS);
        const to = Math.floor(x + BODY_HALF_WIDTH - EPS);
        const top = Math.floor(y - this.height + EPS);
        const bottom = Math.floor(y - EPS);
        for (let row = top; row <= bottom; row++) {
            for (let col = from; col <= to; col++) {
                yield world.getWrapped(col, row);
            }
        }
    }

    collidesSolid(world, x, y) {
        for (const block of this.bodyBlocks(world, x, y)) {
            if (collisionOf(block) === Collision.SOLID) return true;
        }
        return false;
    }

    /** Water or lava anywhere in the body makes the player sink slowly. */
    overlapsFluid(world) {
        for (const block of this.bodyBlocks(world)) {
            if (collisionOf(block) === Collision.FLUID) return true;
        }
        return false;
    }

    /** Lava anywhere in the body ignites the player. Water is a fluid too,
     * but it isn't lava, so it must be told apart by block type. */
    overlapsLava(world) {
        for (const block of this.bodyBlocks(world)) {
            if (block === Blocks.LAVA) return true;
        }
        return false;
    }

    /** Water anywhere in the body puts out the flames. */
    overlapsWater(world) {
        for (const block of this.bodyBlocks(world)) {
            if (block === Blocks.WATER) return true;
        }
        return false;
    }

    /** True for a surface that can hold the player up from above.
     * Water and lava are never surfaces — you sink through them. */
    isStandable(type) {
        return type === Collision.SOLID
            || (type === Collision.PLATFORM && !this.dropping);
    }

    /** First row whose top surface the feet cross while falling, if any. */
    landingRow(world, fromY, toY) {
        // Only surfaces at or below the feet count; otherwise we'd snap upward.
        const first = Math.ceil(fromY - EPS);
        const last = Math.floor(toY + EPS);
        const [from, to] = this.columns;
        for (let row = first; row <= last; row++) {
            for (let col = from; col <= to; col++) {
                if (this.isStandable(collisionOf(world.getWrapped(col, row)))) {
                    return row;
                }
            }
        }
        return null;
    }

    /** Surface the head bumps into while rising. Platforms are jumped through. */
    ceilingAt(world, fromY, toY) {
        const start = Math.floor(fromY - this.height + EPS);
        const end = Math.ceil(toY - this.height - EPS);
        const [from, to] = this.columns;
        for (let surface = start; surface >= end; surface--) {
            for (let col = from; col <= to; col++) {
                if (collisionOf(world.getWrapped(col, surface - 1)) === Collision.SOLID) {
                    return surface;
                }
            }
        }
        return null;
    }

    hasSupport(world) {
        const row = Math.floor(this.y + EPS);
        const [from, to] = this.columns;
        for (let col = from; col <= to; col++) {
            if (this.isStandable(collisionOf(world.getWrapped(col, row)))) {
                return true;
            }
        }
        return false;
    }

    /** If a solid block was placed around the player, lift them out of it at
     * a fixed rate instead of teleporting to the surface. */
    depenetrate(world, dt) {
        if (!this.collidesSolid(world, this.x, this.y)) return;
        let resolved = false;
        // Rising out of the block is the natural fix — the player ends up on
        // its top surface. Search the full world height: a player buried deep
        // in rock has to rise much further than a single block to get clear.
        let high = null;
        for (let d = 0.25; d <= world.height + this.height; d += 0.25) {
            if (!this.collidesSolid(world, this.x, this.y - d)) {
                high = d;
                break;
            }
        }
        if (high !== null) {
            let low = Math.max(0, high - 0.25);
            for (let i = 0; i < 10; i++) {
                const mid = (low + high) / 2;
                if (this.collidesSolid(world, this.x, this.y - mid)) low = mid;
                else high = mid;
            }
            this.y -= Math.min(LIFT_RATE * dt, high);
            resolved = true;
        }
        if (!resolved) {
            // Buried too deep to rise: fall back to the nearest open direction.
            let best = null;
            for (const [dx, dy] of [[0, 1], [-1, 0], [1, 0]]) {
                for (let d = 0.05; d <= 2.001; d += 0.05) {
                    const nx = this.x + dx * d;
                    const ny = this.y + dy * d;
                    if (!this.collidesSolid(world, nx, ny)) {
                        if (!best || d < best.distance) best = { x: nx, y: ny, distance: d };
                        break;
                    }
                }
            }
            if (best) {
                this.x = best.x;
                this.y = best.y;
            }
        }
        this.vy = 0;
        this.onGround = this.hasSupport(world);
    }

    moveHorizontal(dx, world) {
        if (!world) {
            this.x += dx;
            return;
        }
        const steps = Math.max(1, Math.ceil(Math.abs(dx) / MAX_STEP));
        for (let i = 0; i < steps; i++) {
            const next = this.x + dx / steps;
            if (this.collidesSolid(world, next, this.y)) break;
            this.x = wrap(next, world.width);
        }
    }

    moveVertical(dy, world) {
        if (!world) {
            this.y += dy;
            if (this.y >= GROUND_Y) {
                this.y = GROUND_Y;
                this.vy = 0;
                this.onGround = true;
            }
            return;
        }
        const steps = Math.max(1, Math.ceil(Math.abs(dy) / MAX_STEP));
        for (let i = 0; i < steps; i++) {
            const fromY = this.y;
            const toY = fromY + dy / steps;
            if (dy > 0) {
                const row = this.landingRow(world, fromY, toY);
                if (row !== null) {
                    this.y = row;
                    this.vy = 0;
                    this.onGround = true;
                    return;
                }
            } else if (dy < 0) {
                const surface = this.ceilingAt(world, fromY, toY);
                if (surface !== null) {
                    this.y = surface + this.height;
                    this.vy = 0;
                    return;
                }
            }
            if (this.collidesSolid(world, this.x, toY)) {
                this.vy = 0;
                return;
            }
            this.y = toY;
        }
    }

    update(delta, world) {
        const dt = delta / 1000;
        const left = this.keys.has("a") || this.keys.has("arrowleft");
        const right = this.keys.has("d") || this.keys.has("arrowright");
        const dir = Number(right) - Number(left);
        const activeWorld = world && world.width > 0 ? world : null;

        // Keep the walk clip running through brief taps and direction swaps.
        if (dir !== 0) {
            this.walkGrace = WALK_GRACE_MS;
            this.flipped = dir < 0;
        } else {
            this.walkGrace = Math.max(0, this.walkGrace - delta);
        }
        this.walking = this.walkGrace > 0;

        if (activeWorld) this.depenetrate(activeWorld, dt);

        this.moveHorizontal(dir * WALK_SPEED * dt, activeWorld);

        // Water and lava slow the descent: entering halves the current speed,
        // and gravity stays halved for as long as the body is submerged.
        const inFluid = activeWorld ? this.overlapsFluid(activeWorld) : false;
        const inLava = activeWorld ? this.overlapsLava(activeWorld) : false;
        const inWater = activeWorld ? this.overlapsWater(activeWorld) : false;
        if (inFluid && !this.inFluid) this.vy *= 0.5;
        this.inFluid = inFluid;

        if (this.onGround && activeWorld && !this.hasSupport(activeWorld)) {
            this.onGround = false;
        }

        if (!this.onGround) {
            const gravity = inFluid ? GRAVITY * 0.5
                : (this.dropping ? FAST_FALL : GRAVITY);
            this.vy += gravity * dt;
            this.moveVertical(this.vy * dt, activeWorld);
        }
        this.jumping = !this.onGround;

        // Touching lava re-ignites the player; water puts the fire out. Sample
        // before and after moving vertically so a fast pass through a fluid
        // still counts. Away from both, the 5-second burn timer ticks down.
        const touchedLava = activeWorld && (inLava || this.overlapsLava(activeWorld));
        const touchedWater = activeWorld && (inWater || this.overlapsWater(activeWorld));
        if (touchedWater) {
            if (this.burning) this.fire.clear();
            this.burnRemaining = 0;
        } else if (touchedLava) {
            this.burnRemaining = BURN_MS;
        } else {
            this.burnRemaining = Math.max(0, this.burnRemaining - delta);
        }

        this.fire.update(delta, this.burning);
    }

    /** Render the player and its fire at screen (x, y) with the given height. */
    render(ctx, x, y) {
        const h = this.height * BLOCK_SIZE;
        renderPlayer(ctx, this, x, y, h);
        this.fire.draw(ctx, x, y, 2 * h / ART_HEIGHT);

        // NameHolderGraphic is attached to the player, not to the scaled clip.
        ctx.save();
        ctx.translate(Math.round(x), Math.round(y + 10));
        ctx.font = '14px "Bitstream Vera Sans", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.lineJoin = "round";
        ctx.lineWidth = 0.5;
        ctx.strokeStyle = "#ffffffaa";
        ctx.strokeText(this.name, 0, 0);
        ctx.fillStyle = "#990066";
        ctx.fillText(this.name, 0, 0);
        ctx.restore();
    }
}
