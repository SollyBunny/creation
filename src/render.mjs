import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { ART_HEIGHT, renderPlayer } from "./render/player.mjs";
import { FireSystem } from "./render/fire.mjs";
import { renderWorld } from "./render/world.mjs";
import { BLOCK_SIZE, Blocks, makeWorld } from "./world.mjs";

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

// Block palette: the selected button is outlined in the name-text colour.
let selectedBlock = Blocks.PLASMA;
const paletteButtons = [...document.querySelectorAll("#palette button")];
for (const button of paletteButtons) {
    button.addEventListener("click", () => {
        selectedBlock = Number(button.dataset.block);
        for (const other of paletteButtons) {
            other.classList.toggle("selected", other === button);
        }
    });
}

function wrap(value, size) {
    return ((value % size) + size) % size;
}

function placeBlock(sx, sy, block) {
    const x = Math.floor(camera.x + (sx - can.width / 2) / BLOCK_SIZE);
    const y = Math.floor(camera.y + (sy - can.height / 2) / BLOCK_SIZE);
    world.place(wrap(x, world.width), wrap(y, world.height), block);
}

let painting = false;
let lastPaint = null;

function paintAt(event) {
    event.preventDefault();
    const rect = can.getBoundingClientRect();
    const sx = (event.clientX - rect.left) * can.width / rect.width;
    const sy = (event.clientY - rect.top) * can.height / rect.height;
    // The secondary button always erases, regardless of the selected block.
    const block = (event.buttons & 2) ? 0 : selectedBlock;
    const from = lastPaint || { x: sx, y: sy };
    // Sample along the drag so fast movement doesn't leave gaps between blocks.
    const steps = Math.max(1, Math.ceil(Math.hypot(sx - from.x, sy - from.y)
        / (BLOCK_SIZE / 2)));
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        placeBlock(from.x + (sx - from.x) * t, from.y + (sy - from.y) * t, block);
    }
    lastPaint = { x: sx, y: sy };
}

can.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    painting = true;
    lastPaint = null;
    can.setPointerCapture(event.pointerId);
    paintAt(event);
});
can.addEventListener("pointermove", (event) => {
    if (painting) paintAt(event);
});
function stopPainting(event) {
    event?.preventDefault();
    painting = false;
    lastPaint = null;
    if (event && can.hasPointerCapture(event.pointerId)) {
        can.releasePointerCapture(event.pointerId);
    }
}
can.addEventListener("pointerup", stopPainting);
can.addEventListener("pointercancel", stopPainting);
window.addEventListener("pointerup", stopPainting);
can.addEventListener("contextmenu", (event) => event.preventDefault());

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
    const playerHeight = player.height * BLOCK_SIZE;
    renderPlayer(ctx, player, playerHeight, feet.x, feet.y);
    fire.update(delta, keys.has("f"), feet.x, feet.y, player.flipped ? -1 : 1);
    // Flames were originally drawn at 2x the player's artwork scale.
    fire.draw(ctx, feet.x, feet.y, 2 * playerHeight / ART_HEIGHT);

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
    ctx.fillText(`avg ${fps(frameTiming.fpsAvg)} fps`, can.width - 14, can.height - 32);
    ctx.fillText(`min ${fps(frameTiming.fpsMin)} fps`, can.width - 14, can.height - 12);
}
window.requestAnimationFrame(frame);
