// Player state, physics and input. All coordinates are in blocks.
import { FireSystem } from "./render/fire.mjs";
import { ART_HEIGHT, renderPlayer } from "./render/player.mjs";
import { BLOCK_SIZE } from "./world.mjs";

export const GROUND_Y = 32;
const WALK_SPEED = 15; // blocks per second
const JUMP_SPEED = -31;
const GRAVITY = 90;
const FAST_FALL = 180;
const WALK_GRACE_MS = 50;

const CONTROL_KEYS = new Set([
    "a", "d", "w", "s", "f", " ", "arrowleft", "arrowright", "arrowup", "arrowdown",
]);

export class Player {
    constructor(name) {
        this.name = name;
        this.x = 0;
        this.y = 0;
        this.height = 7;
        this.walking = false;
        this.jumping = false;
        this.flipped = false;

        this.vy = 0;
        this.onGround = false;
        this.walkGrace = 0;
        this.keys = new Set();
        this.fire = new FireSystem();

        window.addEventListener("keydown", (event) => {
            const key = event.key.toLowerCase();
            if (CONTROL_KEYS.has(key)) event.preventDefault();
            if ((key === "w" || key === " " || key === "arrowup")
                && this.onGround && !event.repeat) {
                this.vy = JUMP_SPEED;
                this.onGround = false;
            }
            this.keys.add(key);
        });
        window.addEventListener("keyup", (event) => this.keys.delete(event.key.toLowerCase()));
        window.addEventListener("blur", () => this.keys.clear());
    }

    get firing() {
        return this.keys.has("f");
    }

    update(delta, world) {
        const dt = delta / 1000;
        const left = this.keys.has("a") || this.keys.has("arrowleft");
        const right = this.keys.has("d") || this.keys.has("arrowright");
        const dir = Number(right) - Number(left);

        // Keep the walk clip running through brief taps and direction swaps.
        if (dir !== 0) {
            this.walkGrace = WALK_GRACE_MS;
            this.flipped = dir < 0;
        } else {
            this.walkGrace = Math.max(0, this.walkGrace - delta);
        }
        this.walking = this.walkGrace > 0;
        this.x += dir * WALK_SPEED * dt;
        if (world && world.width > 0) {
            this.x = ((this.x % world.width) + world.width) % world.width;
        }

        if (!this.onGround) {
            const fastFall = this.keys.has("s") || this.keys.has("arrowdown");
            this.vy += (fastFall ? FAST_FALL : GRAVITY) * dt;
            this.y += this.vy * dt;
            if (this.y >= GROUND_Y) {
                this.y = GROUND_Y;
                this.vy = 0;
                this.onGround = true;
            }
        }
        this.jumping = !this.onGround;

        this.fire.update(delta, this.firing, this.flipped ? -1 : 1);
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
