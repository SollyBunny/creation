import "./chat.ts";
import { frameTiming, tickFrame } from "./frame-timing.ts";
import "./map-polyfill.ts";
import { clamp, wrappedDelta } from "./math.ts";
import client from "./multi/client.ts";
import { type Player } from "./player.ts";
import { renderWorld } from "./render/world.ts";
import { Block } from "./world.ts";

Error.stackTraceLimit = 15;

// @ts-expect-error Add global debug
globalThis.debug = {
	client,
	frameTiming,
};

let globalErrored = false;
function globalError(error: string) {
	globalErrored = true;
	let element = document.getElementById("error") as HTMLDivElement | undefined;
	if (!element) {
		element = document.createElement("div");
		element.classList.add("error");
		element.id = "error";
		element.append(document.createTextNode("See dev console for more info"));
		document.body.append(element);
	}
	element.insertBefore(document.createElement("br"), element.firstChild);
	element.insertBefore(document.createTextNode(error), element.firstChild);
}

const worldCan = document.getElementById("world-canvas") as HTMLCanvasElement;
const gl = worldCan.getContext("webgl2", { alpha: false, antialias: false });

const can = document.getElementById("canvas") as HTMLCanvasElement;
const ctx = can.getContext("2d", { alpha: true });

if (!ctx) globalError("Failed to create 2d context");
if (!gl) globalError("Failed to create webgl2 context");

if (!globalThis.crossOriginIsolated)
	globalError("Content is not cross origin isolated, cannot create SBA");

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
	const height = window.innerHeight;
	can.width = worldCan.width = width;
	can.height = worldCan.height = height;
	screenZoom = Math.max(width, height) / 800;
}
resize();
window.addEventListener("resize", resize);

/** World-block position to screen pixels. */
function toScreen(x: number, y: number) {
	const blockSize = getBlockSize();
	if (x === client.me.x && y === client.me.y)
		return { x: can.width / 2, y: can.height / 2 + (client.me.height / 2) * blockSize };
	return {
		x: can.width / 2 + wrappedDelta(x - camera.x, client.world.width) * blockSize,
		y: can.height / 2 + wrappedDelta(y - camera.y, client.world.width) * blockSize,
	};
}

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

/** Bresenham between two wrapped cells. The delta takes the short way around
 * the looping world, and every visited cell is wrapped before placement. */
function paintLine(x0: number, y0: number, dx: number, dy: number, block: Block) {
	dx = wrappedDelta(dx, client.world.width);
	dy = wrappedDelta(dy, client.world.height);

	const sx = Math.sign(dx);
	const sy = Math.sign(dy);
	const adx = Math.abs(dx);
	const ady = Math.abs(dy);
	let x = x0;
	let y = y0;
	let err = adx - ady;
	const steps = Math.max(adx, ady);
	for (let i = 0; i <= steps; i++) {
		client.place(x, y, block);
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
		client.place(x, y, paintBlock);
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
	for (const player of client.players.values()) {
		if (player === client.me) continue;
		fn(player);
	}
	return fn(client.me);
}

function time(key: keyof typeof frameTiming, fn: () => void) {
	const start = performance.now();
	fn();
	frameTiming[key] = performance.now() - start;
}

function frame() {
	if (!gl || !ctx) return;

	const dt = tickFrame();
	window.requestAnimationFrame(frame);

	time("deltaUpdate", () => {
		client.me.ud =
			Number(keys.has("w") || keys.has(" ") || keys.has("arrowup")) -
			Number(keys.has("s") || keys.has("arrowdown"));
		client.me.lr =
			Number(keys.has("d") || keys.has("arrowright")) -
			Number(keys.has("a") || keys.has("arrowleft"));

		client.update(dt);

		camera.x = client.me.x;
		camera.y = client.me.y - client.me.height / 2;

		// Keep painting while the button is held, even when the cursor is still:
		// the camera follows the player, so the tile under it changes as we fall
		// or walk. Pointer events alone only fire when the cursor actually moves.
		if (painting && cursor) paintAtScreen(cursor.x, cursor.y);
	});

	time("deltaRender", () => {
		const blockSize = getBlockSize();

		renderWorld(gl, client.world, camera.x, camera.y, blockSize);

		ctx.clearRect(0, 0, can.width, can.height);

		allButMeLast((player) => player.render(ctx, toScreen, blockSize));
		allButMeLast((player) => player.renderSpeech(ctx, toScreen, blockSize));
		allButMeLast((player) => player.renderName(ctx, toScreen, blockSize));

		client.poofs.draw(ctx, toScreen, blockSize);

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
			`ctx ${fps(frameTiming.deltaRender)} update ${fps(frameTiming.deltaUpdate)}`,
			5,
			20,
		);
		if (client.ws.readyState === WebSocket.OPEN)
			drawOutlinedText(`rx ${fps(client.rx)}k tx ${fps(client.tx)}k`, 5, 35);
	});
}

if (!globalErrored) {
	client.connect();
	window.requestAnimationFrame(frame);
}
