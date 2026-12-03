import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { renderWorld } from "./render/world.mjs";
import { PoofSystem } from "./render/poof.mjs";
import { ZapSystem } from "./render/zap.mjs";
import { BLOCK_SIZE, Blocks, makeInitialWorld } from "./world.mjs";
import multi from "./multi/multi.mjs";
import { wrap, wrappedDelta } from "./math.mjs";
import { PLAYER_STEP_MS } from "./multi/constants.mjs";

multi.connect();
const player = multi.me;

globalThis.debug = {
    frameTiming,
    multi
};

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
        x: can.width / 2 + wrappedDelta(x - camera.x, world.width) * BLOCK_SIZE,
        y: can.height / 2 + wrappedDelta(y - camera.y, world.width) * BLOCK_SIZE,
    };
}

function resize() {
    can.width = window.innerWidth;
    can.height = window.innerHeight;
    worldCan.width = can.width;
    worldCan.height = can.height;
}

const poofs = new PoofSystem();
const zaps = new ZapSystem();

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

window.addEventListener("keydown", event => {
    const slot = Number(event.key) - 1;
    if (Number.isInteger(slot) && slot >= 0 && slot < paletteButtons.length) {
        selectButton(paletteButtons[slot]);
    }
});

function putCell(x, y, block) {
    x = wrap(x, world.width);
    y = wrap(y, world.height);
    if (world.get(x, y) === block) return;
    world.place(x, y, block);
    poofs.spawn(x, y);
    zaps.spawn(x, y);
}

/** Bresenham between two wrapped cells. The delta takes the short way around
 * the looping world, and every visited cell is wrapped before placement. */
function paintLine(x0, y0, dx, dy, block) {
    dx = wrappedDelta(dx, world.width);
    dy = wrappedDelta(dy, world.height);

    const sx = Math.sign(dx), sy = Math.sign(dy);
    const adx = Math.abs(dx), ady = Math.abs(dy);
    let x = x0, y = y0;
    let err = adx - ady;
    const steps = Math.max(adx, ady);
    for (let i = 0; i <= steps; i++) {
        putCell(x, y, block);
        if (x === x0 + dx && y === y0 + dy) break;
        const e2 = 2 * err;
        if (e2 > -ady) { err -= ady; x += sx; }
        if (e2 < adx) { err += adx; y += sy; }
    }
}

let painting = false;
let cursor = null;        // last known pointer position in canvas pixels
let lastPaintCell = null; // last painted block, in wrapped world coordinates
let paintBlock = Blocks.PLASMA;

function paintAtScreen(sx, sy) {
    const x = Math.floor(camera.x + (sx - can.width / 2) / BLOCK_SIZE);
    const y = Math.floor(camera.y + (sy - can.height / 2) / BLOCK_SIZE);
    if (lastPaintCell) {
        // The line runs in block space, so it covers cells skipped by a fast
        // cursor *and* by the camera moving with the player between frames.
        paintLine(lastPaintCell.x, lastPaintCell.y,
            x - lastPaintCell.x, y - lastPaintCell.y, paintBlock);
    } else {
        putCell(x, y, paintBlock);
    }
    lastPaintCell = { x, y };
}

function paintAt(event) {
    event.preventDefault();
    const rect = can.getBoundingClientRect();
    cursor = {
        x: (event.clientX - rect.left) * can.width / rect.width,
        y: (event.clientY - rect.top) * can.height / rect.height,
    };
    // The secondary button always erases, regardless of the selected block.
    paintBlock = (event.buttons & 2) ? 0 : selectedBlock;
    paintAtScreen(cursor.x, cursor.y);
}

can.addEventListener("pointerdown", event => {
    event.preventDefault();
    painting = true;
    lastPaintCell = null;
    can.setPointerCapture(event.pointerId);
    paintAt(event);
});
can.addEventListener("pointermove", event => {
    if (painting) paintAt(event);
});
function stopPainting(event) {
    event?.preventDefault();
    painting = false;
    cursor = null;
    lastPaintCell = null;
    if (event && can.hasPointerCapture(event.pointerId)) {
        can.releasePointerCapture(event.pointerId);
    }
}
can.addEventListener("pointerup", stopPainting);
can.addEventListener("pointercancel", stopPainting);
window.addEventListener("pointerup", stopPainting);
can.addEventListener("contextmenu", event => event.preventDefault());

const keys = new Set();
window.addEventListener("keydown", event => {
    keys.add(event.key.toLowerCase());
});
window.addEventListener("keyup", event => keys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());

function frame() {
    const delta = tickFrame();
    window.requestAnimationFrame(frame);

    stepAccumulator += delta;
    while (stepAccumulator >= STEP_MS) {
        const deltaStepStart = performance.now();
        world.step();
        stepAccumulator -= STEP_MS;
        frameTiming.deltaStep = performance.now() - deltaStepStart;
    }

    const deltaUpdateStart = performance.now();

    player.ud = Number(keys.has("w") || keys.has(" ") || keys.has("arrowup")) - Number(keys.has("s") || keys.has("arrowdown"));
    player.lr = Number(keys.has("d") || keys.has("arrowright")) - Number(keys.has("a") || keys.has("arrowleft"));
    for (const p of Object.values(multi.players))
        p.update(delta);
    multi.psa += delta;
    const steps = Math.floor(multi.psa / PLAYER_STEP_MS);
    multi.psa -= steps * PLAYER_STEP_MS;
    for (let i = 0; i < steps; ++i) {
        for (const p of Object.values(multi.players))
            p.step(PLAYER_STEP_MS, world);
    }
    multi.update();

    poofs.update(delta);
    zaps.update(delta);
    camera.x = snapCamera(player.x);
    camera.y = snapCamera(player.y - player.height / 2);

    // Keep painting while the button is held, even when the cursor is still:
    // the camera follows the player, so the tile under it changes as we fall
    // or walk. Pointer events alone only fire when the cursor actually moves.
    if (painting && cursor) paintAtScreen(cursor.x, cursor.y);

    frameTiming.deltaUpdate = performance.now() - deltaUpdateStart;

    if (gl) {
        const deltaRenderGlStart = performance.now();
        renderWorld(gl, world, camera.x, camera.y, 1);
        frameTiming.deltaRenderGl = performance.now() - deltaRenderGlStart;
    }

    const deltaRenderStart = performance.now();

    ctx.clearRect(0, 0, can.width, can.height);

    for (const p of Object.values(multi.players)) {
        const feet = toScreen(p.x, p.y);
        p.render(ctx, feet.x, feet.y);
    }
    poofs.draw(ctx, toScreen);
    zaps.draw(ctx, player, toScreen);

    const fps = (value) => isFinite(value) ? value.toFixed(2) : "--";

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

    drawOutlinedText(`avg ${fps(frameTiming.fpsAvg)} min ${fps(frameTiming.fpsMin)}`, 5, 5);
    drawOutlinedText(`ctx ${fps(frameTiming.deltaRender)} gl ${fps(frameTiming.deltaRenderGl)} update ${fps(frameTiming.deltaUpdate)} step ${fps(frameTiming.deltaStep)}`, 5, 20);

    frameTiming.deltaRender = performance.now() - deltaRenderStart;
}
window.requestAnimationFrame(frame);
