import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { renderPlayer } from "./render/player.mjs";
import { FireSystem } from "./render/fire.mjs";
import { renderWorld } from "./render/world.mjs";
import { BLOCK_SIZE, makeWorld } from "./world.mjs";

/** @type {HTMLCanvasElement} */
const worldCan = document.getElementById("world-canvas");
const gl = worldCan?.getContext("webgl2", { alpha: false, antialias: false });

/** @type {HTMLCanvasElement} */
const can = document.getElementById("canvas");
const ctx = can.getContext("2d", { alpha: true });
if (!ctx) {
    alert("Failed to create draw context");
}
if (!gl) {
    console.warn("WebGL2 unavailable; using the flat background");
}

// Game coordinates are in blocks. BLOCK_SIZE converts them to screen pixels.
const GROUND_Y = 32; // world surface, in blocks
const WALK_SPEED = 15; // blocks per second
const JUMP_SPEED = -31;
const GRAVITY = 90;
const FAST_FALL = 180;

const camera = { x: 0, y: 0 };

function createWorld() {
    return makeWorld(256, 64, GROUND_Y);
}

/** World-block position to screen pixels. */
function toScreen(x, y) {
    return {
        x: can.width / 2 + (x - camera.x) * BLOCK_SIZE,
        y: can.height / 2 + (y - camera.y) * BLOCK_SIZE,
    };
}

function resize() {
    can.width = window.innerWidth;
    can.height = window.innerHeight;
    if (gl) {
        worldCan.width = can.width;
        worldCan.height = can.height;
    }
}

const player = {
    x: 0,
    y: 0,
    height: 7,
    walking: false,
    jumping: false,
    flipped: false,
    name: "Aura",
};
let vy = 0;
let onGround = false;
let walkGrace = 0;
const keys = new Set();
const WALK_GRACE_MS = 50;

resize();
let world = createWorld();
window.addEventListener("resize", resize);

const CONTROL_KEYS = new Set([
    "a", "d", "w", "s", "f", " ", "arrowleft", "arrowright", "arrowup", "arrowdown",
]);

const fire = new FireSystem();

window.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if (CONTROL_KEYS.has(key)) event.preventDefault();
    if ((key === "w" || key === " " || key === "arrowup")
        && onGround && !event.repeat) {
        vy = JUMP_SPEED;
        onGround = false;
    }
    keys.add(key);
});
window.addEventListener("keyup", (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());

function updatePlayer(delta) {
    const dt = Math.min(delta, 100) / 1000;
    const left = keys.has("a") || keys.has("arrowleft");
    const right = keys.has("d") || keys.has("arrowright");
    const dir = Number(right) - Number(left);

    // Keep the walk clip running through brief taps and direction swaps.
    if (dir !== 0) {
        walkGrace = WALK_GRACE_MS;
        player.flipped = dir < 0;
    } else {
        walkGrace = Math.max(0, walkGrace - delta);
    }
    player.walking = walkGrace > 0;
    player.x += dir * WALK_SPEED * dt;
    player.x = ((player.x % world.width) + world.width) % world.width;

    if (!onGround) {
        const fastFall = keys.has("s") || keys.has("arrowdown");
        vy += (fastFall ? FAST_FALL : GRAVITY) * dt;
        player.y += vy * dt;
        if (player.y >= GROUND_Y) {
            player.y = GROUND_Y;
            vy = 0;
            onGround = true;
        }
    }
    player.jumping = !onGround;
}

function frame() {
    const delta = tickFrame();
    window.requestAnimationFrame(frame);
    updatePlayer(delta);
    camera.x = player.x;
    camera.y = player.y - player.height / 2;

    if (gl) {
        renderWorld(gl, world, camera.x, camera.y, 1);
        ctx.clearRect(0, 0, can.width, can.height);
    } else {
        const floor = toScreen(0, GROUND_Y).y;
        ctx.fillStyle = "#2b303a";
        ctx.fillRect(0, floor, can.width, can.height - floor);
        ctx.strokeStyle = "#4a5160";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, floor + 1);
        ctx.lineTo(can.width, floor + 1);
        ctx.stroke();
    }

    const feet = toScreen(player.x, player.y);
    renderPlayer(ctx, player, player.height * BLOCK_SIZE, feet.x, feet.y);
    fire.update(delta, keys.has("f"), feet.x, feet.y, player.flipped ? -1 : 1);
    fire.draw(ctx, feet.x, feet.y);

    // NameHolderGraphic is attached to the player, not to the scaled clip.
    ctx.save();
    ctx.translate(Math.round(feet.x), Math.round(feet.y + 10));
    ctx.font = '14px "Bitstream Vera Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = "#ffffffaa";
    ctx.strokeText(player.name, 0, 0);
    ctx.fillStyle = "#990066";
    ctx.fillText(player.name, 0, 0);
    ctx.restore();

    ctx.fillStyle = "#8d96a6";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("A / D — walk     W / Space — jump     S — fast fall     F — fire", 14, 12);

    const fps = (value) => isFinite(value) ? value.toFixed(1) : "--";
    ctx.textAlign = "right";
    ctx.fillText(`avg ${fps(frameTiming.fpsAvg)} fps`, can.width - 14, 12);
    ctx.fillText(`min ${fps(frameTiming.fpsMin)} fps`, can.width - 14, 32);
}
window.requestAnimationFrame(frame);
