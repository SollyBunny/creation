// Player state, physics and input. All coordinates are in blocks.
import { FireSystem } from "./render/fire.mjs";
import { renderPlayer } from "./render/player.mjs";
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
const FAST_FALL = 0.002;
const MAX_SPEED = 0.49;
const FLUID_X_DAMP = 0.6;
const FLUID_Y_DAMP = 0.95;
const FLUID_DOWN_DAMP = 0.995;
const MAX_STEPS_PER_FRAME = 64;

const BURN_MS = 5000; // how long the player stays on fire after touching lava
const BODY_WIDTH = 3;
const MAX_STEP = 0.25; // sweep in small steps so walls can't be tunnelled through
const LIFT_RATE = 30; // blocks per second when rising out of a solid block
const EPS = 1e-6;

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
        this.y = 16;
        this.height = 7;
        this.dir = 0;
        this.up = false;
        this.down = false;
        this.walking = false;
        this.jumping = false;
        this.flipped = false;
        this.vx = 0;
        this.vy = 0;
        this.stepAccumulator = 0;
        this.fire = new FireSystem();
        this.burnRemaining = 0;
        // Overwritten with the exact per-frame nail position on first render.
        this.zapOrigin = { x: 0, y: 0 };
    }

    get columns() {
        const from = Math.floor(this.x - BODY_WIDTH / 2 + EPS);
        const to = Math.floor(this.x + BODY_WIDTH / 2 - EPS);
        return [from, to];
    }

    /** Every block the player's body currently overlaps. */
    *bodyBlocks(world, x = this.x, y = this.y) {
        const from = Math.floor(x - BODY_WIDTH / 2 + EPS);
        const to = Math.floor(x + BODY_WIDTH / 2 - EPS);
        const top = Math.floor(y - this.height + EPS);
        const bottom = Math.floor(y - EPS);
        for (let row = top; row <= bottom; row++) {
            for (let col = from; col <= to; col++) {
                yield world.getWrapped(col, row);
            }
        }
    }

    isBlocking(type) {
        return collisionOf(type) === Collision.SOLID;
    }

    isStandable(type) {
        return this.isBlocking(type)
            || (collisionOf(type) === Collision.PLATFORM && !this.down);
    }

    isLiquid(type) {
        return type === Blocks.WATER || type === Blocks.LAVA;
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

    depenetrate(dt, world) {
        if (!this.collidesSolid(world, this.x, this.y)) return;
        let high = LIFT_RATE * dt;
        for (let dy = MAX_STEP; dy < LIFT_RATE * dt; d += MAX_STEP) {
            if (!this.collidesSolid(world, this.x, this.y - d)) {
                high = d;
                break;
            }
        }
        this.y -= high;
        this.yv = 0;
    }

    moveHorizontal(dx, world) {
        const steps = Math.max(1, Math.ceil(Math.abs(dx) / MAX_STEP));
        for (let i = 0; i < steps; i++) {
            const next = this.x + dx / steps;
            if (this.collidesSolid(world, next, this.y)) break;
            this.x = next;
        }
    }

    /** Returns true if this step ended with the feet on a surface. */
    moveVertical(dy, world) {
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

    /** Ported from §@$§.step()/§class§()/move()/§=E§. */
    step(dt, world) {
        this.depenetrate(dt / 1000, world);
        const landed = this.moveVertical(this.vy, world);
        this.moveHorizontal(this.vx, world);

        this.x = wrap(this.x, world.width);
        this.y = wrap(this.y, world.height);

        const body = Array.from(this.bodyBlocks(world));
        const inWater = body.some(block => block === Blocks.WATER);
        const inLava = body.some(block => block === Blocks.LAVA);
        const inFluid = inWater || inLava;
        const onGround = landed || this.hasSupport(world);
        const canJump = onGround || inFluid;

        this.vx = this.dir * WALK_SPEED;
        if (onGround) this.vy = 0;
        else this.vy += this.down ? FAST_FALL : GRAVITY;
        if (this.up && canJump) this.vy = JUMP_SPEED;
        if (inFluid) {
            this.vx *= FLUID_X_DAMP;
            this.vy *= this.down ? FLUID_DOWN_DAMP : FLUID_Y_DAMP;
        }
        this.vx = clamp(this.vx, -MAX_SPEED, MAX_SPEED);
        this.vy = clamp(this.vy, -MAX_SPEED, MAX_SPEED);

        this.jumping = !canJump || this.yv < 0;
        if (this.dir !== 0)
            this.flipped = this.dir < 0;
        this.walking = this.dir !== 0;

        if (inWater) {
            this.fire.clear();
            this.burnRemaining = 0;
        } else if (inLava) {
            this.burnRemaining = BURN_MS;
        } else {
            this.burnRemaining = Math.max(0, this.burnRemaining - dt);
        }
    }

    update(dt, world) {
        this.stepAccumulator += dt;
        let steps = 0;
        while (this.stepAccumulator >= PHYSICS_STEP_MS && steps < MAX_STEPS_PER_FRAME) {
            this.stepAccumulator -= PHYSICS_STEP_MS;
            this.step(PHYSICS_STEP_MS, world);
            steps++;
        }

        this.fire.update(dt, this.burnRemaining > 0);
    }

    /** Render the player and its fire at screen (x, y) with the given height. */
    render(ctx, x, y) {
        const h = this.height * BLOCK_SIZE;
        renderPlayer(ctx, this, x, y, h);
        this.fire.draw(ctx, x, y, h);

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
