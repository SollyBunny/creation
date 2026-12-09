// Player state, physics and input. All coordinates are in blocks.
import { clamp, wrap } from "./math.ts";
import { PLAYER_DEFAULT_COLOR, PLAYER_MAX_SPEED, PLAYER_STEP_MS } from "./multi/shared.ts";
import { FireSystem } from "./render/fire.ts";
import { renderPlayer } from "./render/player.ts";
import { drawSpeech, speechDuration } from "./render/speech.ts";
import { ZapSystem } from "./render/zap.ts";
import type { ToScreen } from "./types.ts";
import { Block, type World } from "./world.ts";

// Original physics from the v33 decomp, local-player class §;J§/§@$§.
// The shipped AS is full of junk branches; `ffdec -deobfuscate max <swf> <out>`
// then exporting scripts gives clean code. The original map works in pixels
// with 10 px tiles (§^E§/§ >§, §8@§), so these per-step values are divided
// by 10 to get block units:
//
//   §>9§ = 5          ms per step (200 Hz)        -> PLAYER_STEP_MS
//   §53§ = 1          px/step walk                -> 20 blocks/s
//   jump §+G§ = -1    px/step                     -> -20 blocks/s, 5-block apex
//   §@I§ = 0.01       px/step² gravity            -> 40 blocks/s²
//   §-7§ = §1%§ = 4.9 px/step speed clamp         -> ±0.49 blocks/step
//   in fluid: xv *= 0.6, yv *= 0.95 (0.995 with down held)
//
// There is no horizontal acceleration and no ground friction: §class§ sets
// xv straight from the keys on every step, and skips gravity while grounded.
// Two features from the previous build are kept on top of that model, per
// request: holding down doubles gravity (fast fall) and drops through metal.
const WALK_SPEED = 0.1;
const JUMP_SPEED = -0.1;
const GRAVITY = 0.001;
const FAST_FALL = 0.002;
const FLUID_X_DAMP = 0.6;
const FLUID_Y_DAMP = 0.95;
const FLUID_DOWN_DAMP = 0.995;

const BURN_MS = 5000; // how long the player stays on fire after touching lava
const BODY_WIDTH = 3;
const MAX_STEP = 0.25; // sweep in small steps so walls can't be tunnelled through
const LIFT_RATE = 30; // blocks per second when rising out of a solid block
const EPS = 1e-6;

const TYPING_ANIMATION_TIME = 500; // how long between each typing animation frame

/** How each block interacts with the player's body. */
enum Collision {
	NONE, // pass straight through
	SOLID, // blocks movement from every direction
	PLATFORM, // pass through, but can be stood on from above
	FLUID, // pass through, but slow falling
}

const COLLISION_OF = {
	[Block.AIR]: Collision.NONE,
	[Block.PLASMA]: Collision.SOLID,
	[Block.DIRT]: Collision.SOLID,
	[Block.STEEL]: Collision.PLATFORM,
	[Block.WATER]: Collision.FLUID,
	[Block.LAVA]: Collision.FLUID,
	[Block.GRASS]: Collision.SOLID,
	[Block.ROCK]: Collision.SOLID,
	[Block.ELECTRICITY]: Collision.NONE,
};

export class Player {
	// Synced by server
	name = "?";
	hue: number | undefined = undefined;
	x = 0;
	y = 0;
	xv = 0;
	yv = 0;
	lr = 0;
	ud = 0;
    psa = 0;
    typing = false;

	height = 7;
	walking = false;
	jumping = false;
	flipped = false;

	burn = 0;
	fire = new FireSystem();

	// Overwritten with the exact per-frame nail position on first render.
	zapOrigin = { x: 0, y: 0 };
	zaps = new ZapSystem();

	speech: string | undefined = undefined;
    speechDuration: number = 0;

    typingAnimStep: number = 0;
    typingAnimAccumulator: number = 0;

	get chatColor() {
		return this.hue === undefined ? PLAYER_DEFAULT_COLOR : `hsl(${this.hue}, 75%, 50%)`;
	}

	get columns() {
		const from = Math.floor(this.x - BODY_WIDTH / 2 + EPS);
		const to = Math.floor(this.x + BODY_WIDTH / 2 - EPS);
		return [from, to];
	}

	/** Every block the player's body currently overlaps. */
	*bodyBlocks(world: World, x = this.x, y = this.y) {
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

	isBlocking(block: Block) {
		return COLLISION_OF[block] === Collision.SOLID;
	}

	isStandable(block: Block) {
		return (
			this.isBlocking(block) || (COLLISION_OF[block] === Collision.PLATFORM && this.ud >= 0)
		);
	}

	isLiquid(block: Block) {
		return block === Block.WATER || block === Block.LAVA;
	}

	collidesSolid(world: World, x: number, y: number) {
		for (const block of this.bodyBlocks(world, x, y)) {
			if (this.isBlocking(block)) return true;
		}
		return false;
	}

	/** First row whose top surface the feet cross while falling, if any. */
	landingRow(world: World, fromY: number, toY: number) {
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
	ceilingAt(world: World, fromY: number, toY: number) {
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
	hasSupport(world: World) {
		const row = Math.floor(this.y + EPS);
		const [from, to] = this.columns;
		for (let col = from; col <= to; col++) {
			if (this.isStandable(world.getWrapped(col, row))) return true;
		}
		return false;
	}

	depenetrate(dt: number, world: World) {
		if (!this.collidesSolid(world, this.x, this.y)) return;
		let high = LIFT_RATE * dt;
		for (let d = MAX_STEP; d < LIFT_RATE * dt; d += MAX_STEP) {
			if (!this.collidesSolid(world, this.x, this.y - d)) {
				high = d;
				break;
			}
		}
		this.y -= high;
		this.yv = 0;
	}

	moveHorizontal(dx: number, world: World) {
		const steps = Math.max(1, Math.ceil(Math.abs(dx) / MAX_STEP));
		for (let i = 0; i < steps; i++) {
			const next = this.x + dx / steps;
			if (this.collidesSolid(world, next, this.y)) break;
			this.x = next;
		}
	}

	/** Returns true if this step ended with the feet on a surface. */
	moveVertical(dy: number, world: World) {
		const steps = Math.max(1, Math.ceil(Math.abs(dy) / MAX_STEP));
		for (let i = 0; i < steps; i++) {
			const fromY = this.y;
			const toY = fromY + dy / steps;
			if (dy > 0) {
				const row = this.landingRow(world, fromY, toY);
				if (row !== null) {
					this.y = row;
					this.yv = 0;
					return true;
				}
			} else if (dy < 0) {
				const surface = this.ceilingAt(world, fromY, toY);
				if (surface !== null) {
					this.y = surface + this.height;
					this.yv = 0;
					return false;
				}
			}
			if (this.collidesSolid(world, this.x, toY)) {
				this.yv = 0;
				return false;
			}
			this.y = toY;
		}
		return false;
	}

	/** Ported from §@$§.step()/§class§()/move()/§=E§. */
	step(dt: number, world: World) {
		this.depenetrate(dt / 1000, world);
		const landed = this.moveVertical(this.yv, world);
		this.moveHorizontal(this.xv, world);

		this.x = wrap(this.x, world.width);
		this.y = wrap(this.y, world.height);

		const body = Array.from(this.bodyBlocks(world));
		const inWater = body.some((block) => block === Block.WATER);
		const inLava = body.some((block) => block === Block.LAVA);
		const inFluid = inWater || inLava;
		const onGround = landed || this.hasSupport(world);
		const canJump = onGround || inFluid;

		this.xv = this.lr * WALK_SPEED;
		if (onGround) this.yv = 0;
		else this.yv += this.ud < 0 ? FAST_FALL : GRAVITY;
		if (this.ud > 0 && canJump) this.yv = JUMP_SPEED;
		if (inFluid) {
			this.xv *= FLUID_X_DAMP;
			this.yv *= this.ud < 0 ? FLUID_DOWN_DAMP : FLUID_Y_DAMP;
		}
		this.xv = clamp(this.xv, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED);
		this.yv = clamp(this.yv, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED);

		this.jumping = !canJump || this.yv < 0;
		if (this.lr !== 0) this.flipped = this.lr < 0;
		this.walking = this.lr !== 0;

		if (inWater) {
			this.fire.clear();
			this.burn = 0;
		} else if (inLava) {
			this.burn = BURN_MS;
		} else {
			this.burn = Math.max(0, this.burn - dt);
		}
	}

	update(dt: number, world: World) {
		this.psa += dt;
		const steps = Math.floor(this.psa / PLAYER_STEP_MS);
		this.psa -= steps * PLAYER_STEP_MS;
		for (let i = 0; i < steps; ++i) this.step(PLAYER_STEP_MS, world);
		this.fire.update(dt, this.burn > 0);
		this.zaps.update(dt);
        this.speechDuration = Math.max(0, this.speechDuration - dt);

        if (this.typing) {
            this.typingAnimAccumulator += dt;
            if (this.typingAnimAccumulator > TYPING_ANIMATION_TIME) {
                this.typingAnimAccumulator %= TYPING_ANIMATION_TIME;
                this.typingAnimStep += 1;
                this.typingAnimStep %= 3;
            }
        } else {
            this.typingAnimAccumulator = 0;
            this.typingAnimStep = 0;
        }
	}

	speak(msg: string) {
		this.speech = msg;
		this.speechDuration = speechDuration(msg) * 1000;
	}

    render(ctx: CanvasRenderingContext2D, toScreen: ToScreen, blockSize: number) {
		const h = this.height * blockSize;
		const pos = toScreen(this.x, this.y);
		renderPlayer(ctx, this, pos, h);
		this.fire.draw(ctx, pos, h);
		this.zaps.draw(ctx, this, toScreen, blockSize);
	}

    renderSpeech(ctx: CanvasRenderingContext2D, toScreen: ToScreen, blockSize: number) {
        let text: string;
        if (this.speechDuration > 0 && this.speech)
            text = this.speech;
        else if (this.typing)
            text = ".".repeat(this.typingAnimStep + 1);
        else
            return;
		drawSpeech(ctx, text, this, toScreen, blockSize);
	}

	renderName(ctx: CanvasRenderingContext2D, toScreen: ToScreen, blockSize: number) {
		const pos = toScreen(this.x, this.y + 1);
		ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.scale(blockSize / 10, blockSize / 10);
		ctx.font = '14px "Bitstream Vera Sans", sans-serif';
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.lineJoin = "round";
		ctx.lineWidth = 0.5;
		ctx.strokeStyle = "white";
		ctx.strokeText(this.name, 0, 0);
		ctx.fillStyle = PLAYER_DEFAULT_COLOR;
		ctx.fillText(this.name, 0, 0);
		ctx.restore();
	}
}
