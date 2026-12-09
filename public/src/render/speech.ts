// In-world speech bubbles, ported from the decompiled Flash game.
//
// Graphics: symbol 177 (SpeechGraphic) = tail shape 174 + 9-slice body shape
// 175/sprite 176. Text layout: §?4§ / § in§ (110 px wrap, 20 px line spacing),
// sized and placed by §0"§; the bubble follows the player at (x, y - 65) and
// is mirrored when the player faces left (§;J§/§<5§ showSpeech).

import { type Player } from "../player.ts";
import { type ToScreen } from "../types.ts";
import { SPEECH } from "./speech-data.ts";

const tailFill = new Path2D(SPEECH.tail[0]);
const tailStroke = new Path2D(SPEECH.tail[1]);
const bodyFill = new Path2D(SPEECH.body[0]);
const bodyStroke = new Path2D(SPEECH.body[1]);

const FONT = `${SPEECH.fontSize}px "${SPEECH.fontFamily}", sans-serif`;

export interface SpeechLayout {
	lines: string[];
	textWidth: number;
	textHeight: number;
	bodyWidth: number;
	bodyHeight: number;
	bodyY: number;
	graphicX: number;
	textX: number;
	textY: number;
}

function measure(ctx: CanvasRenderingContext2D, text: string) {
	return ctx.measureText(text).width;
}

/** The exact word-wrap loop from § in§.§>7§: append a word at a time, split
 * only on spaces, and when a line would exceed maxWidth either push the word
 * to the next line or, for a single overlong word, cut it character by
 * character and carry the remainder over. */
function wrap(ctx: CanvasRenderingContext2D, text: string): string[] {
	const lines: string[] = [];
	let remaining = text;
	while (remaining.length > 0) {
		let line = "";
		const words = remaining.split(" ");
		while (words.length > 0) {
			let word = words.shift()!;
			if (line !== "") word = " " + word;
			const candidate = line + word;
			if (measure(ctx, candidate) > SPEECH.maxWidth) {
				if (line === "") {
					// A single word wider than the bubble: truncate it to fit.
					let fit = word;
					while (fit.length > 0 && measure(ctx, fit) > SPEECH.maxWidth) {
						fit = fit.slice(0, -1);
					}
					if (fit.length === 0) fit = word.slice(0, 1); // always progress
					line = fit;
					words.unshift(word.slice(fit.length));
				} else {
					words.unshift(word); // including its leading space, as in Flash
				}
				break;
			}
			line = candidate;
		}
		lines.push(line);
		remaining = words.join(" ");
	}
	return lines;
}

/** Bubble duration in seconds from §;J§/§<5§: clamp(2 + len * 0.075, 2, 10). */
export function speechDuration(text: string) {
	return Math.max(
		SPEECH.minDuration,
		Math.min(SPEECH.maxDuration, SPEECH.minDuration + text.length * SPEECH.durationPerChar),
	);
}

/** Compute the bubble's text/body geometry. Sets ctx.font for measuring. */
export function layoutSpeech(
	ctx: CanvasRenderingContext2D,
	text: string,
	flipped: boolean,
): SpeechLayout {
	ctx.font = FONT;
	const lines = wrap(ctx, text);
	const metrics = lines.map((line) => ctx.measureText(line));
	const textWidth = Math.max(0, ...metrics.map((m) => m.width));

	// With textBaseline "top", a line's glyph ink runs from
	// fontAscent - actualAscent to fontAscent + actualDescent relative to its
	// draw y. Size the body around the real ink box so the vertical margins
	// are SPEECH.padding too, instead of a font-size guess.
	const fontAscent = metrics[0]?.fontBoundingBoxAscent ?? SPEECH.fontSize;
	const inkTop =
		lines.length === 0
			? 0
			: Math.min(...metrics.map((m) => fontAscent - m.actualBoundingBoxAscent));
	const inkBottom =
		lines.length === 0
			? 0
			: Math.max(...metrics.map((m) => fontAscent + m.actualBoundingBoxDescent));
	const textHeight =
		lines.length === 0 ? 0 : (lines.length - 1) * SPEECH.lineHeight + (inkBottom - inkTop);
	const bodyWidth = textWidth + SPEECH.padding * 2;
	const bodyHeight = textHeight + SPEECH.padding * 2;

	// §0"§: graphic.x = ±20, body.y = -height/2 - 5. The body instance's own
	// x is 25 (from sprite 177's PlaceObject2). The original's extra -5 on
	// the right-facing text x gives uneven padding (10 left / 20 right); leave
	// it out so the text is inset equally from every side, like margin: auto.
	const bodyY = -bodyHeight / 2 + SPEECH.bubbleOffsetY;
	const graphicX = flipped ? -SPEECH.graphicX : SPEECH.graphicX;
	const textX = flipped
		? -textWidth - SPEECH.graphicX - SPEECH.padding - SPEECH.bodyX
		: SPEECH.graphicX + SPEECH.padding + SPEECH.bodyX;
	const textY = bodyY + SPEECH.padding - inkTop;

	return { lines, textWidth, textHeight, bodyWidth, bodyHeight, bodyY, graphicX, textX, textY };
}

/** Draw the 9-slice body (DefineScalingGrid on sprite 176). The source graphic
 * includes the 3 px semi-transparent stroke around the 81.5 px rounded square;
 * when the destination is smaller than the fixed corners, Flash scales the
 * whole graphic down instead of inverting the middle slice. */
function drawBody(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
	const [sx0, sx1, sy0, sy1] = SPEECH.source;
	const [gx0, gx1, gy0, gy1] = SPEECH.grid;
	let left = gx0 - sx0;
	let right = sx1 - gx1;
	let top = gy0 - sy0;
	let bottom = sy1 - gy1;
	if (w < left + right) {
		const scale = w / (sx1 - sx0);
		left *= scale;
		right *= scale;
	}
	if (h < top + bottom) {
		const scale = h / (sy1 - sy0);
		top *= scale;
		bottom *= scale;
	}

	const srcX = [sx0, gx0, gx1, sx1];
	const srcY = [sy0, gy0, gy1, sy1];
	const dstX = [x, x + left, x + w - right, x + w];
	const dstY = [y, y + top, y + h - bottom, y + h];

	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			const dx0 = dstX[i],
				dx1 = dstX[i + 1];
			const dy0 = dstY[j],
				dy1 = dstY[j + 1];
			if (dx1 <= dx0 || dy1 <= dy0) continue;
			const sx = srcX[i],
				sy = srcY[j];
			const scaleX = (dx1 - dx0) / (srcX[i + 1] - sx);
			const scaleY = (dy1 - dy0) / (srcY[j + 1] - sy);
			ctx.save();
			ctx.beginPath();
			ctx.rect(dx0, dy0, dx1 - dx0, dy1 - dy0);
			ctx.clip();
			ctx.translate(dx0 - sx * scaleX, dy0 - sy * scaleY);
			ctx.scale(scaleX, scaleY);
			ctx.fill(bodyFill, "evenodd");
			ctx.stroke(bodyStroke);
			ctx.restore();
		}
	}
}

export function drawSpeech(
	ctx: CanvasRenderingContext2D,
	player: Player,
	toScreen: ToScreen,
	blockSize: number,
) {
	// TODO: handle scaling properly
	if (player.speechDuration <= 0 || !player.speech) return;
	const pos = toScreen(player.x, player.y - player.height + SPEECH.anchorY / 10);

	ctx.save();
	ctx.translate(pos.x, pos.y);
	ctx.scale(blockSize / 10, blockSize / 10);

	const layout = layoutSpeech(ctx, player.speech, player.flipped);

	ctx.save();
	ctx.translate(layout.graphicX, 0);
	if (player.flipped) ctx.scale(-1, 1);
	ctx.fillStyle = "#ffffff";
	ctx.strokeStyle = "rgba(255, 255, 255, 0.5019608)";
	ctx.lineWidth = SPEECH.bodyStrokeWidth;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.fill(tailFill, "evenodd");
	ctx.stroke(tailStroke);
	drawBody(ctx, SPEECH.bodyX, layout.bodyY, layout.bodyWidth, layout.bodyHeight);
	ctx.restore();

	ctx.fillStyle = SPEECH.color;
	ctx.font = FONT;
	ctx.textAlign = "left";
	ctx.textBaseline = "top";
	for (let i = 0; i < layout.lines.length; i++)
		ctx.fillText(layout.lines[i], layout.textX, layout.textY + i * SPEECH.lineHeight);

	ctx.restore();
}
