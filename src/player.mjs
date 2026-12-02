// Player state, physics and input. All coordinates are in blocks.
import { FireSystem } from "./render/fire.mjs";
import { ART_HEIGHT, renderPlayer } from "./render/player.mjs";
import { ZAP_ORIGINS } from "./render/zap-origin-data.mjs";
import { BLOCK_SIZE, Blocks, Collision, collisionOf } from "./world.mjs";

export const GROUND_Y = 32;

// Original physics from the v33 decomp, local-player class §;J§/§@$§.
// The shipped AS is full of junk branches; `ffdec -deobfuscate max <swf> <out>`
// then exporting scripts gives clean code. The original map works in pixels
// with 10 px tiles (§^E§/§ >§, §8@§), so these per-step values are divided
// by 10 to get block units:
//
//   §>9§ = 5          ms per step (200 Hz)        -> PHYSICS_STEP_MS
//   §53§ = 1          px/step walk                -> 20 blocks/s
//   jump §+G§ = -1    px/step                     -> -20 blocks/s, 5-block apex
//   §@I§ = 0.01       px/step² gravity            -> 40 blocks/s²
//   §-7§ = §1%§ = 4.9 px/step speed clamp         -> ±0.49 blocks/step
//   in fluid: vx *= 0.6, vy *= 0.95 (0.995 with down held)
//
// There is no horizontal acceleration and no ground friction: §class§ sets
// vx straight from the keys on every step, and skips gravity while grounded.
// Two features from the previous build are kept on top of that model, per
// request: holding down doubles gravity (fast fall) and drops through metal.
export const PHYSICS_STEP_MS = 5;
const WALK_SPEED = 0.1;
const JUMP_SPEED = -0.1;
const GRAVITY = 0.001;
const FAST_FALL = 0.002; // blocks per step², twice the original gravity
const MAX_SPEED = 0.49;
const FLUID_X_DAMP = 0.6;
const FLUID_Y_DAMP = 0.95;
const FLUID_DOWN_DAMP = 0.995;
const MAX_STEPS_PER_FRAME = 64;

const BURN_MS = 5000; // how long the player stays on fire after touching lava
const WALK_GRACE_MS = 50;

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

function clamp(value, lo, hi) {
    return value < lo ? lo : value > hi ? hi : value;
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
        // Overwritten with the exact per-frame nail position on first render.
        const artScale = this.height * BLOCK_SIZE / ART_HEIGHT;
        this.zapOrigin = {
            x: ZAP_ORIGINS.stand[0][0] * artScale,
            y: ZAP_ORIGINS.stand[0][1] * artScale,
        };

        this.vx = 0;
        this.vy = 0;
        this.onGround = false;
        this.inFluid = false;
        this.onLava = false;
        this.onWater = false;
        this.stepAccumulator = 0;
        this.walkGrace = 0;
        this.keys = new Set();
        this.fire = new FireSystem();
        this.burnRemaining = 0;

        // The original reads held keys in each 5 ms step (§[?§). Jump is not
        // an edge-triggered impulse: up && grounded is re-tested every step.
        window.addEventListener("keydown", (event) => {
            const key = event.key.toLowerCase();
            if (CONTROL_KEYS.has(key)) event.preventDefault();
            this.keys.add(key);
        });
        window.addEventListener("keyup", (event) => this.keys.delete(event.key.toLowerCase()));
        window.addEventListener("blur", () => this.keys.clear());
    }

    get burning() {
        return this.burnRemaining > 0;
    }

    get left() {
        return this.keys.has("a") || this.keys.has("arrowleft");
    }

    get right() {
        return this.keys.has("d") || this.keys.has("arrowright");
    }

    get up() {
        return this.keys.has("w") || this.keys.has(" ") || this.keys.has("arrowup");
    }

    get down() {
        return this.keys.has("s") || this.keys.has("arrowdown");
    }

    /** Holding down lets the player drop through metal platforms. */
    get dropping() {
        return this.down;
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

    /** Blocks that stop movement from every direction. */
    isBlocking(type) {
        return type === Blocks.ELECTRICITY || collisionOf(type) === Collision.SOLID;
    }

    /** Surfaces that can hold the player up from above. Metal is a one-way
     * platform: it holds while down is released, and is passed through while
     * down is held. */
    isStandable(type) {
        return this.isBlocking(type)
            || (collisionOf(type) === Collision.PLATFORM && !this.dropping);
    }

    isLiquid(type) {
        return type === Blocks.WATER || type === Blocks.LAVA;
    }

    /** The original checks a single point at the player's feet and the tile
     * directly above it (§=E§), not the whole body, for ground / fluid / fire. */
    sampleTiles(world) {
        const col = Math.floor(this.x + EPS);
        const row = Math.floor(this.y + EPS);
        return {
            feet: world.getWrapped(col, row),
            above: world.getWrapped(col, row - 1),
        };
    }

    collidesSolid(world, x, y) {
        for (const block of this.bodyBlocks(world, x, y)) {
            if (this.isBlocking(block)) return true;
        }
        return false;
    }

    /** First row whose top surface the feet cross while falling, if any. */
    landingRow(world, fromY, toY) {
        // Only surfaces at or below the feet count; otherwise we'd snap upward.
        const first = Math.ceil(fromY - EPS);
        const last = Math.floor(toY + EPS);
        const [from, to] = this.columns;
        for (let row = first; row <= last; row++) {
            for (let col = from; col <= to; col++) {
                if (this.isStandable(world.getWrapped(col, row))) return row;
            }
        }
        return null;
    }

    /** Surface the head bumps into while rising. */
    ceilingAt(world, fromY, toY) {
        const start = Math.floor(fromY - this.height + EPS);
        const end = Math.ceil(toY - this.height - EPS);
        const [from, to] = this.columns;
        for (let surface = start; surface >= end; surface--) {
            for (let col = from; col <= to; col++) {
                if (this.isBlocking(world.getWrapped(col, surface - 1))) return surface;
            }
        }
        return null;
    }

    /** Any standable block under any part of the body. Using a feet-point
     * sample alone flickers when the player straddles an edge: the point is
     * over air every other step while the body is still supported. */
    hasSupport(world) {
        const row = Math.floor(this.y + EPS);
        const [from, to] = this.columns;
        for (let col = from; col <= to; col++) {
            if (this.isStandable(world.getWrapped(col, row))) return true;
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

    /** Returns true if this step ended with the feet on a surface. */
    moveVertical(dy, world) {
        if (!world) {
            this.y += dy;
            if (this.y >= GROUND_Y) {
                this.y = GROUND_Y;
                this.vy = 0;
                return true;
            }
            return false;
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
                    return true;
                }
            } else if (dy < 0) {
                const surface = this.ceilingAt(world, fromY, toY);
                if (surface !== null) {
                    this.y = surface + this.height;
                    this.vy = 0;
                    return false;
                }
            }
            if (this.collidesSolid(world, this.x, toY)) {
                this.vy = 0;
                return false;
            }
            this.y = toY;
        }
        return false;
    }

    /** One 5 ms physics step, ported from §@$§.step()/§class§()/move()/§=E§. */
    step(stepMs, world) {
        // §class§ — vx is absolute, never accelerated; gravity is skipped
        // while grounded, then jump overwrites vy. Fluid damping applies
        // after gravity, and both axes are clamped at the end.
        this.vx = this.right ? WALK_SPEED : this.left ? -WALK_SPEED : 0;
        if (this.onGround) this.vy = 0;
        else this.vy += this.dropping ? FAST_FALL : GRAVITY;
        if (this.up && this.onGround) this.vy = JUMP_SPEED;
        if (this.inFluid) {
            this.vx *= FLUID_X_DAMP;
            this.vy *= this.down ? FLUID_DOWN_DAMP : FLUID_Y_DAMP;
        }
        this.vx = clamp(this.vx, -MAX_SPEED, MAX_SPEED);
        this.vy = clamp(this.vy, -MAX_SPEED, MAX_SPEED);

        if (world) this.depenetrate(world, stepMs / 1000);
        const landed = this.moveVertical(this.vy, world);
        // Horizontal movement is swept separately so a wall is not tunnelled
        // through at the original's 4.9 px/step terminal speed.
        if (world) this.moveHorizontal(this.vx, world);

        if (world) {
            const { feet, above } = this.sampleTiles(world);
            this.onLava = feet === Blocks.LAVA || above === Blocks.LAVA;
            this.onWater = feet === Blocks.WATER || above === Blocks.WATER;
            this.inFluid = this.isLiquid(feet) || this.isLiquid(above);
            // §=E§: grounded when the feet tile is non-liquid, or liquid
            // while up is held (the original's buoyant jump). Body-wide
            // support keeps this stable while the player straddles an edge.
            // Metal only counts while down is released, so it can be dropped through.
            this.onGround = landed || this.hasSupport(world)
                || (this.isLiquid(feet) && this.up);
        } else {
            this.onLava = this.onWater = this.inFluid = false;
            this.onGround = landed;
        }
    }

    update(delta, world) {
        const activeWorld = world && world.width > 0 ? world : null;

        // Keep the walk clip running through brief taps and direction swaps.
        const dir = Number(this.right) - Number(this.left);
        if (dir !== 0) {
            this.walkGrace = WALK_GRACE_MS;
            this.flipped = dir < 0;
        } else {
            this.walkGrace = Math.max(0, this.walkGrace - delta);
        }
        this.walking = this.walkGrace > 0;

        // The original runs a fixed 5 ms step from ENTER_FRAME (§@$§).
        this.stepAccumulator += delta;
        let steps = 0;
        while (this.stepAccumulator >= PHYSICS_STEP_MS && steps < MAX_STEPS_PER_FRAME) {
            this.stepAccumulator -= PHYSICS_STEP_MS;
            this.step(PHYSICS_STEP_MS, activeWorld);
            steps++;
        }
        this.jumping = !this.onGround;

        if (this.onWater) {
            if (this.burning) this.fire.clear();
            this.burnRemaining = 0;
        } else if (this.onLava) {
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
