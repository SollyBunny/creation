import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { Player } from "./player.mjs";
import { renderWorld } from "./render/world.mjs";
import { BLOCK_SIZE, Blocks, makeInitialWorld } from "./world.mjs";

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
const camera = { x: 0, y: 0 };

function createWorld() {
    return makeInitialWorld(256, 256);
}

// The original client applied one authoritative tile step every 250 ms while
// rendering at 30 fps. Keep the same cadence for the local simulation.
const STEP_MS = 250;
let stepAccumulator = 0;

/** Snap a block-space camera position to whole screen pixels, so the world
 * texture is always sampled at the same sub-pixel phase and cannot flicker
 * by one texel as the player moves between positions. */
function snapCamera(value) {
    return Math.round(value * BLOCK_SIZE) / BLOCK_SIZE;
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

const player = new Player("Aura");

resize();
let world = createWorld();
window.addEventListener("resize", resize);

// Block palette: the selected button is outlined in the name-text colour.
let selectedBlock = Blocks.PLASMA;
const paletteButtons = [...document.querySelectorAll("#palette button")];

function selectButton(button) {
    selectedBlock = Number(button.dataset.block);
    for (const other of paletteButtons) {
        other.classList.toggle("selected", other === button);
    }
}

for (const button of paletteButtons) {
    button.addEventListener("click", () => selectButton(button));
}

// Number keys select palette slots: 1 plasma, 2 dirt, 3 steel, 4 water,
// 5 lava, 6 electricity.
window.addEventListener("keydown", (event) => {
    const slot = Number(event.key) - 1;
    if (Number.isInteger(slot) && slot >= 0 && slot < paletteButtons.length) {
        selectButton(paletteButtons[slot]);
    }
});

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

function frame() {
    const delta = tickFrame();
    window.requestAnimationFrame(frame);

    stepAccumulator += delta;
    while (stepAccumulator >= STEP_MS) {
        world.step();
        stepAccumulator -= STEP_MS;
    }

    player.update(delta, world);
    camera.x = snapCamera(player.x);
    camera.y = snapCamera(player.y - player.height / 2);

    if (gl) {
        renderWorld(gl, world, camera.x, camera.y, 1);
        ctx.clearRect(0, 0, can.width, can.height);
    }

    const feet = toScreen(player.x, player.y);
    player.render(ctx, feet.x, feet.y);

    const fps = (value) => isFinite(value) ? value.toFixed(1) : "--";

    ctx.fillStyle = "black";
    ctx.font = '12px "Bitstream Vera Sans", sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";

    const drawOutlinedText = (text, x, y) => {
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
    };

    drawOutlinedText(`avg ${fps(frameTiming.fpsAvg)} fps`, 5, 5);
    drawOutlinedText(`min ${fps(frameTiming.fpsMin)} fps`, 5, 20);
}
window.requestAnimationFrame(frame);
