import "./chat.ts";
import { frameTiming, tickFrame } from "./frame-timing.ts";
import "./map-polyfill.ts";
import { clamp, wrap, wrappedDelta } from "./math.ts";
import multi from "./multi/multi.ts";
import { type Player } from "./player.ts";
import { PoofSystem } from "./render/poof.ts";
import { renderWorld } from "./render/world.ts";
import { Block } from "./world.ts";

multi.connect();

Error.stackTraceLimit = 15;

// @ts-expect-error Add global debug
globalThis.debug = {
	multi,
	frameTiming,
};

const worldCan = document.getElementById("world-canvas") as HTMLCanvasElement;
const gl = worldCan.getContext("webgl2", { alpha: false, antialias: false });

const can = document.getElementById("canvas") as HTMLCanvasElement;
const ctx = can.getContext("2d", { alpha: true });

if (!ctx) alert("Failed to create 2d context");
if (!gl) alert("Failed to create webgl2 context");

// Game coordinates are in blocks. BLOCK_SIZE converts them to screen pixels.
const camera = { x: 0, y: 0 };
let playerZoom = 1;
let screenZoom = 1;
function getBlockSize() {
	const BLOCK_SIZE = 10;
	return BLOCK_SIZE * playerZoom * playerZoom * screenZoom;
}

function resize() {
    const width = window.innerWidth;
    const height = window.innerHeight
	can.width = worldCan.width = width;
	can.height = worldCan.height = height;
    screenZoom = Math.max(width, height) / 800;
}
resize();
window.addEventListener("resize", resize);

/** World-block position to screen pixels. */
function toScreen(x: number, y: number) {
	const blockSize = getBlockSize();
	if (x === multi.me.x && y === multi.me.y)
		return { x: can.width / 2, y: can.height / 2 + (multi.me.height / 2) * blockSize };
	return {
		x: can.width / 2 + wrappedDelta(x - camera.x, multi.world.width) * blockSize,
		y: can.height / 2 + wrappedDelta(y - camera.y, multi.world.width) * blockSize,
	};
}

const poofs = new PoofSystem();

// Block palette: the selected button is outlined in the name-text colour.
let selectedBlock = Block.PLASMA;
const paletteButtons = Array.from(
	document.querySelectorAll("#palette button"),
) as HTMLButtonElement[];

function selectButton(button: HTMLButtonElement) {
	selectedBlock = Number(button.dataset.block);
	for (const other of paletteButtons) {
		other.classList.toggle("selected", other === button);
	}
}

for (const button of paletteButtons) {
	button.addEventListener("click", () => selectButton(button));
}

window.addEventListener("keydown", (event) => {
	const slot = Number(event.key) - 1;
	if (Number.isInteger(slot) && slot >= 0 && slot < paletteButtons.length) {
		selectButton(paletteButtons[slot]);
	}
});

export function placeBlock(player: Player | undefined, x: number, y: number, block: Block) {
	multi.world.place(x, y, block);
	poofs.spawn(x, y);
	player?.zaps.spawn(x, y);
}

function localPlaceBlock(x: number, y: number, block: Block) {
	x = wrap(x, multi.world.width);
	y = wrap(y, multi.world.height);
	if (multi.world.get(x, y) === block) return;
	multi.place(x, y, block);
}

/** Bresenham between two wrapped cells. The delta takes the short way around
 * the looping world, and every visited cell is wrapped before placement. */
function paintLine(x0: number, y0: number, dx: number, dy: number, block: Block) {
	dx = wrappedDelta(dx, multi.world.width);
	dy = wrappedDelta(dy, multi.world.height);

	const sx = Math.sign(dx);
	const sy = Math.sign(dy);
	const adx = Math.abs(dx);
	const ady = Math.abs(dy);
	let x = x0;
	let y = y0;
	let err = adx - ady;
	const steps = Math.max(adx, ady);
	for (let i = 0; i <= steps; i++) {
		localPlaceBlock(x, y, block);
		if (x === x0 + dx && y === y0 + dy) break;
		const e2 = 2 * err;
		if (e2 > -ady) {
			err -= ady;
			x += sx;
		}
		if (e2 < adx) {
			err += adx;
			y += sy;
		}
	}
}

let painting = false;
let cursor: { x: number; y: number } | undefined = undefined; // last known pointer position in canvas pixels
let lastPaintCell: { x: number; y: number } | undefined = undefined; // last painted block, in wrapped world coordinates
let paintBlock = Block.PLASMA;

function paintAtScreen(sx: number, sy: number) {
	const blockSize = getBlockSize();
	const x = Math.floor(camera.x + (sx - can.width / 2) / blockSize);
	const y = Math.floor(camera.y + (sy - can.height / 2) / blockSize);
	if (lastPaintCell) {
		// The line runs in block space, so it covers cells skipped by a fast
		// cursor *and* by the camera moving with the player between frames.
		paintLine(
			lastPaintCell.x,
			lastPaintCell.y,
			x - lastPaintCell.x,
			y - lastPaintCell.y,
			paintBlock,
		);
	} else {
		localPlaceBlock(x, y, paintBlock);
	}
	lastPaintCell = { x, y };
}

function paintAt(event: PointerEvent) {
	event.preventDefault();
	const rect = can.getBoundingClientRect();
	cursor = {
		x: ((event.clientX - rect.left) * can.width) / rect.width,
		y: ((event.clientY - rect.top) * can.height) / rect.height,
	};
	// The secondary button always erases, regardless of the selected block.
	paintBlock = event.buttons & 2 ? 0 : selectedBlock;
	paintAtScreen(cursor.x, cursor.y);
}

function stopPainting(event: PointerEvent) {
	event?.preventDefault();
	painting = false;
	cursor = undefined;
	lastPaintCell = undefined;
	if (event && can.hasPointerCapture(event.pointerId)) {
		can.releasePointerCapture(event.pointerId);
	}
}

can.addEventListener("pointerdown", (event) => {
	event.preventDefault();
	painting = true;
	lastPaintCell = undefined;
	can.setPointerCapture(event.pointerId);
	paintAt(event);
});
can.addEventListener("pointermove", (event) => {
	if (painting) paintAt(event);
});
can.addEventListener("pointerup", stopPainting);
can.addEventListener("pointercancel", stopPainting);
window.addEventListener("pointerup", stopPainting);
can.addEventListener("contextmenu", (event) => event.preventDefault());

const keys = new Set();
window.addEventListener("keydown", (event) => {
	keys.add(event.key.toLowerCase());
});
window.addEventListener("keyup", (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());
can.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.shiftKey) return;
	if (event.deltaY > 0) {
		playerZoom -= 0.1;
	} else if (event.deltaY < 0) {
		playerZoom += 0.1;
	}
	playerZoom = clamp(playerZoom, 0.5, 2);
});

function allButMeLast<T>(fn: (player: Player) => T): T {
	for (const player of multi.players.values()) {
		if (player === multi.me) continue;
		fn(player);
	}
	return fn(multi.me);
}

function frame() {
	if (!gl || !ctx) return;

	const blockSize = getBlockSize();

	const dt = tickFrame();
	window.requestAnimationFrame(frame);

	const deltaUpdateStart = performance.now();

	multi.me.ud =
		Number(keys.has("w") || keys.has(" ") || keys.has("arrowup")) -
		Number(keys.has("s") || keys.has("arrowdown"));
	multi.me.lr =
		Number(keys.has("d") || keys.has("arrowright")) -
		Number(keys.has("a") || keys.has("arrowleft"));

	if (allButMeLast((player) => player.update(dt, multi.world))) multi.update(dt);

	poofs.update(dt);
	camera.x = multi.me.x;
	camera.y = multi.me.y - multi.me.height / 2;

	// Keep painting while the button is held, even when the cursor is still:
	// the camera follows the player, so the tile under it changes as we fall
	// or walk. Pointer events alone only fire when the cursor actually moves.
	if (painting && cursor) paintAtScreen(cursor.x, cursor.y);

	frameTiming.deltaUpdate = performance.now() - deltaUpdateStart;

	const deltaRenderGlStart = performance.now();
	renderWorld(gl, multi.world, camera.x, camera.y, blockSize);
	frameTiming.deltaRenderGl = performance.now() - deltaRenderGlStart;

	const deltaRenderStart = performance.now();

	ctx.clearRect(0, 0, can.width, can.height);

	allButMeLast((player) => player.render(ctx, toScreen, blockSize));
	allButMeLast((player) => player.renderSpeech(ctx, toScreen, blockSize));
	allButMeLast((player) => player.renderName(ctx, toScreen, blockSize));

	poofs.draw(ctx, toScreen, blockSize);

	const fps = (value: number) => (isFinite(value) ? value.toFixed(2) : "--");

	ctx.fillStyle = "black";
	ctx.font = '12px "Bitstream Vera Sans", sans-serif';
	ctx.textAlign = "left";
	ctx.textBaseline = "top";
	ctx.lineJoin = "round";
	ctx.lineWidth = 2;
	ctx.strokeStyle = "#ffffff";

	const drawOutlinedText = (text: string, x: number, y: number) => {
		ctx.strokeText(text, x, y);
		ctx.fillText(text, x, y);
	};

	drawOutlinedText(`avg ${fps(frameTiming.fpsAvg)} min ${fps(frameTiming.fpsMin)}`, 5, 5);
	drawOutlinedText(
		`ctx ${fps(frameTiming.deltaRender)} gl ${fps(frameTiming.deltaRenderGl)} update ${fps(frameTiming.deltaUpdate)}`,
		5,
		20,
	);
	if (multi.ws.readyState === WebSocket.OPEN)
		drawOutlinedText(`rx ${fps(multi.rx)}k tx ${fps(multi.tx)}k`, 5, 35);

	frameTiming.deltaRender = performance.now() - deltaRenderStart;
}

if (gl && ctx) window.requestAnimationFrame(frame);
