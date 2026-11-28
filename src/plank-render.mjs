// Runtime renderer for the plank avatar.
//
// The decompiled SWF drives the plank with three MovieClips:
//   PlankStandGraphic (141) - 1 static frame
//   PlankWalkGraphic  (129) - 17 frames, loops
//   PlankJumpGraphic  (138) - 16 frames, stops on the last one
//
// Arms and legs are morph shapes whose `ratio` changes every timeline frame.
// Everything is drawn from the shape paths and morph data at runtime, so the
// animation can be advanced by a continuous frame position (no fixed fps cap)
// and the avatar bitmap can be swapped at any time.

import { PLANK } from "./plank-data.mjs";

const characters = PLANK.characters;
const FRAMES_PER_SECOND = 30;
export const PLANK_FPS = FRAMES_PER_SECOND;

export const STATE_SPRITES = { stand: 141, walk: 129, jump: 138 };
export const STATE_FRAMES = { stand: 1, walk: 17, jump: 16 };

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function buildPath(commands) {
    const path = new Path2D();
    for (let i = 0; i < commands.length; i++) {
        const c = commands[i];
        if (c[0] === "M") path.moveTo(c[1], c[2]);
        else if (c[0] === "L") path.lineTo(c[1], c[2]);
        else if (c[0] === "Q") path.quadraticCurveTo(c[1], c[2], c[3], c[4]);
        else if (c[0] === "Z") path.closePath();
    }
    return path;
}

function interpolatePath(a, b, t) {
    const out = [];
    for (let i = 0; i < a.length; i++) {
        const from = a[i];
        const to = b[i];
        if (!to) {
            out.push(from);
            continue;
        }
        const cmd = [from[0]];
        for (let j = 1; j < from.length; j++) {
            cmd.push(from[j] + (to[j] - from[j]) * t);
        }
        out.push(cmd);
    }
    return out;
}

// cache static Path2D objects by a serialized command string
const staticPaths = new Map();
function pathFor(commands) {
    const key = JSON.stringify(commands);
    let p = staticPaths.get(key);
    if (!p) {
        p = buildPath(commands);
        staticPaths.set(key, p);
    }
    return p;
}

// ---------------------------------------------------------------------------
// Color helpers
// ---------------------------------------------------------------------------

function cssColor(col, alpha = 1) {
    if (!col) return null;
    return `rgba(${col[0]},${col[1]},${col[2]},${(col[3] / 255) * alpha})`;
}

function applyTransform(ctx, tr) {
    ctx.transform(tr[0], tr[1], tr[2], tr[3], tr[4], tr[5]);
}

function gradientStyle(ctx, grad) {
    const tm = grad.tm;
    // The gradient is defined in user space and mapped by gradientTransform.
    const x0 = tm[0] * grad.x1 + tm[4];
    const y0 = tm[1] * grad.x1 + tm[5];
    const x1 = tm[0] * grad.x2 + tm[4];
    const y1 = tm[1] * grad.x2 + tm[5];
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [offset, color, opacity] of grad.stops) {
        g.addColorStop(offset, cssColor(color, opacity));
    }
    return g;
}

function applyColorTransform(color, ct) {
    if (!color || !ct) return color;
    const { rm = 256, gm = 256, bm = 256, am = 256, ra = 0, ga = 0, ba = 0, aa = 0 } = ct;
    return [
        Math.min(255, Math.round(color[0] * rm / 256 + ra)),
        Math.min(255, Math.round(color[1] * gm / 256 + ga)),
        Math.min(255, Math.round(color[2] * bm / 256 + ba)),
        Math.min(255, Math.round(color[3] * am / 256 + aa)),
    ];
}

function drawPaths(ctx, paths, morphT, ct) {
    for (const p of paths) {
        ctx.save();
        // FFDec exports shape paths with a translation-only <g transform>
        // that re-centres them for preview; the path coordinates themselves
        // are already absolute SWF pixels in the character's coordinate space.
        // Applying that translation here would offset every shape.

        let commands = p.d;
        if (morphT > 0 && p.d0 && p.d1) {
            commands = interpolatePath(p.d0, p.d1, morphT);
        }
        const path = morphT > 0 && p.d0 && p.d1 ? buildPath(commands) : pathFor(commands);

        if (p.fill) {
            let style;
            if (p.fill.grad) {
                style = gradientStyle(ctx, p.fill.grad);
            } else {
                const color = applyColorTransform(p.fill, ct);
                style = cssColor(color, p.op);
            }
            if (style) {
                ctx.fillStyle = style;
                ctx.fill(path, p.rule);
            }
        }
        if (p.stroke) {
            const color = applyColorTransform(p.stroke, ct);
            const style = cssColor(color);
            if (style) {
                ctx.strokeStyle = style;
                ctx.lineWidth = p.sw;
                ctx.lineJoin = "round";
                ctx.lineCap = "round";
                ctx.stroke(path);
            }
        }
        ctx.restore();
    }
}

// ---------------------------------------------------------------------------
// Timeline evaluation with continuous frame positions
// ---------------------------------------------------------------------------

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function lerpMatrix(a, b, t) {
    const m = new Array(6);
    for (let i = 0; i < 6; i++) m[i] = lerp(a[i], b[i], t);
    return m;
}

function lerpColorTransform(a, b, t) {
    if (!a && !b) return null;
    if (!a) return b;
    if (!b) return a;
    const out = {};
    for (const k of ["rm", "gm", "bm", "am", "ra", "ga", "ba", "aa"]) {
        const av = a[k] === undefined || a[k] === null ? (k.endsWith("m") ? 256 : 0) : a[k];
        const bv = b[k] === undefined || b[k] === null ? (k.endsWith("m") ? 256 : 0) : b[k];
        out[k] = lerp(av, bv, t);
    }
    return out;
}

// Resolve one frame position into a placed-character list by interpolating
// between the two surrounding timeline frames. Characters that only exist in
// one of the two frames snap to that frame, matching the SWF's place/remove.
function placementsAt(frames, framePos) {
    const last = frames.length - 1;
    if (framePos <= 0 || last === 0) return frames[0];
    if (framePos >= last) return frames[last];
    const i = Math.floor(framePos);
    const t = framePos - i;
    if (t === 0) return frames[i];
    const a = frames[i];
    const b = frames[i + 1];
    const byDepth = new Map();
    for (const p of a) byDepth.set(p.d, { p, fromA: true });
    for (const p of b) {
        const entry = byDepth.get(p.d);
        if (entry) entry.pB = p;
        else byDepth.set(p.d, { pB: p });
    }
    const out = [];
    for (const { p, pB } of byDepth.values()) {
        if (p && pB && p.c === pB.c) {
            out.push({
                d: p.d,
                c: p.c,
                m: lerpMatrix(p.m, pB.m, t),
                r: lerp(p.r, pB.r, t),
                n: p.n || pB.n,
                ct: lerpColorTransform(p.ct, pB.ct, t),
            });
        } else if (pB) {
            out.push(pB);
        } else {
            out.push(p);
        }
    }
    out.sort((x, y) => x.d - y.d);
    return out;
}

// ---------------------------------------------------------------------------
// Character drawing
// ---------------------------------------------------------------------------

function drawCharacter(ctx, id, ratio, faceImage) {
    const def = characters[String(id)];
    if (!def) return;

    if (def.kind === "shape" || def.kind === "morph") {
        // The original adds the player's avatar Bitmap to `body.face`, on top
        // of the default face shape (character 76). Replace only that shape.
        if (id === 76) {
            if (readyImage(faceImage)) {
                ctx.drawImage(faceImage, 0, 0, 40, 40);
            } else {
                drawPaths(ctx, def.paths, 0, null);
            }
            return;
        }
        drawPaths(ctx, def.paths, def.kind === "morph" ? ratio : 0, null);
    } else if (def.kind === "sprite") {
        const frame = def.frames[0] || [];
        drawPlacements(ctx, frame, faceImage);
    }
}

function drawPlacements(ctx, placements, faceImage) {
    for (const pl of placements) {
        // character 107 is the textBox; the name is drawn separately
        if (pl.c === 107) continue;
        ctx.save();
        applyTransform(ctx, pl.m);
        drawCharacter(ctx, pl.c, pl.r / 65536, faceImage);
        ctx.restore();
    }
}

function readyImage(img) {
    return img && img.complete && img.naturalWidth > 0;
}

/**
 * Draw the plank avatar into `ctx` (already translated/scaled to the player).
 * `framePos` is a continuous timeline position; `faceImage` replaces the
 * default avatar bitmap.
 */
export function drawPlank(ctx, state, framePos, faceImage) {
    const sprite = STATE_SPRITES[state] || STATE_SPRITES.stand;
    const frames = characters[String(sprite)].frames;
    const placements = placementsAt(frames, framePos);
    drawPlacements(ctx, placements, faceImage);
}

/** Advance a continuous frame position by a time delta in milliseconds. */
export function advanceFrame(framePos, state, deltaMs) {
    const advanced = framePos + deltaMs * FRAMES_PER_SECOND / 1000;
    const count = STATE_FRAMES[state] || 1;
    if (state === "jump") return Math.min(advanced, count - 1);
    return advanced % count;
}
