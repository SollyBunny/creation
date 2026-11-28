// Runtime renderer for the plank avatar. All geometry comes from the SVG
// exports in plank-data.mjs; morph shapes are interpolated by the exact
// ratios from the SWF timeline. No bitmap assets are used.

import { FRAMES, MORPHS, PATHS, PLANK_FPS, STATE_FRAMES } from "./plank-data.mjs";

export { PLANK_FPS, STATE_FRAMES };

const FRAME_MS = 1000 / PLANK_FPS;
const SETTLE_FRAMES = 2; // limb morph between stand and an active clip

// --- SVG path handling ----------------------------------------------------

const COMMAND_SIZES = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };

function parsePath(d) {
    const tokens = d.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
    if (!tokens) return [];
    const out = [];
    let i = 0, command = null;
    while (i < tokens.length) {
        if (/[A-Za-z]/.test(tokens[i])) {
            command = tokens[i++];
        } else if (!command) {
            break;
        }
        const upper = command.toUpperCase();
        const size = COMMAND_SIZES[upper];
        if (size === undefined) { i++; continue; }
        const args = tokens.slice(i, i + size).map(Number);
        if (args.length < size) break;
        i += size;
        out.push([upper, ...args]);
        // SVG allows implicit repetition (M/L/Q with several point groups).
        if (upper === "M") command = "L";
    }
    return out;
}

function interpolate(a, b, t) {
    const out = [];
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        const from = a[i], to = b[i];
        if (from[0] !== to[0]) {
            out.push(t < 0.5 ? from : to);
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

const commandCache = new Map();
function commands(d) {
    let c = commandCache.get(d);
    if (!c) {
        c = parsePath(d);
        commandCache.set(d, c);
    }
    return c;
}

const pathCache = new Map();
function pathFor(cmds) {
    const key = JSON.stringify(cmds);
    let p = pathCache.get(key);
    if (!p) {
        p = new Path2D();
        let x = 0, y = 0;
        for (const c of cmds) {
            switch (c[0]) {
                case "M": x = c[1]; y = c[2]; p.moveTo(x, y); break;
                case "L": x = c[1]; y = c[2]; p.lineTo(x, y); break;
                case "H": x = c[1]; p.lineTo(x, y); break;
                case "V": y = c[1]; p.lineTo(x, y); break;
                case "Q": x = c[3]; y = c[4]; p.quadraticCurveTo(c[1], c[2], x, y); break;
                case "C": x = c[5]; y = c[6]; p.bezierCurveTo(c[1], c[2], c[3], c[4], x, y); break;
                case "Z": p.closePath(); break;
            }
        }
        pathCache.set(key, p);
    }
    return p;
}

function rgba(c, alpha = 1) {
    if (!c) return null;
    return `rgba(${c[0]},${c[1]},${c[2]},${c[3] * alpha})`;
}

// --- drawing --------------------------------------------------------------

function currentCommands(prim) {
    if (prim.k === "morph") {
        const morph = MORPHS[prim.id];
        if (!morph) return [];
        return interpolate(commands(morph.d0), commands(morph.d1), prim.r);
    }
    return commands(PATHS[prim.p]);
}

function splitSubpaths(cmds) {
    const out = [];
    let current = null;
    for (const c of cmds) {
        if (c[0] === "M" || !current) {
            current = [];
            out.push(current);
        }
        current.push(c);
    }
    return out;
}

function drawPrimitive(ctx, prim, options = {}) {
    const m = options.m || prim.m;
    const alpha = options.alpha ?? 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);

    const path = pathFor(options.cmds || currentCommands(prim));

    if (prim.g) {
        const g = prim.g;
        const grad = ctx.createLinearGradient(g.x0, g.y0, g.x1, g.y1);
        for (const [offset, col, opacity] of g.stops) {
            grad.addColorStop(offset, rgba(col, opacity) || "rgba(0,0,0,0)");
        }
        ctx.fillStyle = grad;
        ctx.fill(path, prim.rule || "nonzero");
    } else if (prim.f && prim.f[3] > 0) {
        ctx.fillStyle = rgba(prim.f);
        ctx.fill(path, prim.rule || "evenodd");
    }
    if (prim.s && prim.s.c && prim.s.c[3] > 0) {
        ctx.strokeStyle = rgba(prim.s.c);
        ctx.lineWidth = prim.s.w;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke(path);
    }
    ctx.restore();
}

function lerpMatrix(a, b, t) {
    return a.map((v, i) => v + (b[i] - v) * t);
}

// Limb slots shared by stand and the two active clips. Every limb stroke has
// a slot (arm1/arm2/leg1/leg2/head-anchor) and a layer (shadow/normal).
const ACTIVE_SLOTS = {
    walk: {
        101: "arm1", 109: "arm2", 110: "leg1", 111: "leg2",
        115: "arm1", 116: "arm2", 117: "leg1",
        118: "arm1", 119: "arm2", 120: "leg1", 121: "leg2",
        122: "arm1", 123: "arm2", 124: "leg2",
        125: "arm1", 126: "arm2", 127: "leg1", 128: "leg2",
    },
    jump: {
        130: "arm1", 131: "arm2", 132: "leg1", 133: "leg2",
        134: "arm1", 135: "arm2", 136: "leg1", 137: "leg2",
    },
};
const STAND_SUBPATHS = ["leg1", "arm2", "leg2"];

// Some jump limbs are authored tip-to-root while stand/walk are root-to-tip.
// Interpolating them directly flips the stroke, so align the direction first.
function transformPoint(m, p) {
    return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

function orientCommands(cmds, m, reference, refM) {
    if (cmds.length === 2 && reference.length === 2
        && cmds[0][0] === "M" && cmds[1][0] === "Q"
        && reference[0][0] === "M" && reference[1][0] === "Q") {
        const [s] = [[reference[0][1], reference[0][2]]].map((p) => transformPoint(refM, p));
        const [rs, re] = [[cmds[0][1], cmds[0][2]], [cmds[1][3], cmds[1][4]]]
            .map((p) => transformPoint(m, p));
        if (Math.hypot(s[0] - re[0], s[1] - re[1])
            < Math.hypot(s[0] - rs[0], s[1] - rs[1])) {
            return [["M", cmds[1][3], cmds[1][4]],
                ["Q", cmds[1][1], cmds[1][2], cmds[0][1], cmds[0][2]]];
        }
    }
    return cmds;
}

function limbEndPoints(cmds, m) {
    if (!cmds.length) return [[0, 0], [0, 0]];
    const first = cmds[0];
    const last = cmds[cmds.length - 1];
    const end = last[0] === "Q" ? [last[3], last[4]]
        : last[0] === "L" ? [last[1], last[2]]
            : [first[1], first[2]];
    return [[first[1], first[2]], end]
        .map((p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]);
}

function limbInfo(frame, state) {
    const out = [];
    const layers = {};
    const occurrences = {};
    for (const p of frame) {
        const c = p.c ?? 0;
        const charOcc = occurrences[c] || 0;
        occurrences[c] = charOcc + 1;
        let entries = [];
        if (state === "stand" || state === undefined) {
            if (p.c === 139) {
                entries = [{ slot: "arm1", cmds: splitSubpaths(currentCommands(p))[0] }];
            } else if (p.c === 140) {
                const groups = splitSubpaths(currentCommands(p));
                entries = STAND_SUBPATHS.map((slot, i) => ({ slot, cmds: groups[i] }));
            }
        } else {
            const slot = ACTIVE_SLOTS[state]?.[p.c];
            if (slot) entries = [{ slot, cmds: currentCommands(p) }];
        }
        for (const e of entries) {
            const layer = layers[e.slot] || 0;
            layers[e.slot] = layer + 1;
            out.push({ slot: e.slot, layer, cmds: e.cmds, m: p.m, prim: p, key: `${c}:${charOcc}` });
        }
    }
    return out;
}

// Joints are always placed in the same order: three copies of each limb tip,
// then three for the head. Nearest-limb matching swaps them on some frames,
// so the role comes from the placement index instead.
const STAND_JOINT_ROLES = [
    "leg2", "leg2", "leg2",
    "leg1", "leg1", "leg1",
    "arm1", "arm1", "arm1",
    "arm2", "arm2", "arm2",
    "head", "head", "head",
];
const ACTIVE_JOINT_ROLES = [
    "arm1", "arm1", "arm1",
    "arm2", "arm2", "arm2",
    "leg1", "leg1", "leg1",
    "leg2", "leg2", "leg2",
    "head", "head", "head",
];

function jointInfo(frame, limbs, state) {
    const roles = state === "stand" ? STAND_JOINT_ROLES : ACTIVE_JOINT_ROLES;
    const byRole = new Map(limbs.map((l) => [`${l.slot}:${l.layer}`, l]));
    const occurrences = {};
    return frame.map((p) => {
        if (p.c !== 102) return null;
        const occ = occurrences[102] || 0;
        occurrences[102] = occ + 1;
        const slot = roles[occ] || "head";
        const epIndex = slot === "head" ? 0 : 1;
        const limb = byRole.get(`${slot}:${occ % 2}`) || byRole.get(`${slot}:0`);
        const end = limb ? limbEndPoints(limb.cmds, limb.m)[epIndex] : null;
        return {
            slot,
            epIndex,
            offset: end ? [p.m[4] - end[0], p.m[5] - end[1]] : [0, 0],
            layer: occ % 3,
            key: `102:${occ}`,
            prim: p,
        };
    });
}

/** Morph every primitive of `source` into `target` over t (0 → 1). */
function drawBlend(ctx, source, target, t, srcState, dstState, jointCache) {
    const srcLimbs = limbInfo(source, srcState);
    const dstLimbs = limbInfo(target, dstState);
    const dstLimbByRole = new Map();
    for (const l of dstLimbs) {
        const src = srcLimbs.find((s) => s.slot === l.slot && s.layer === l.layer);
        if (src) l.cmds = orientCommands(l.cmds, l.m, src.cmds, src.m);
        dstLimbByRole.set(`${l.slot}:${l.layer}`, l);
    }
    const srcJoints = jointInfo(source, srcLimbs, srcState);
    const dstJoints = jointInfo(target, dstLimbs, dstState);
    if (jointCache) {
        for (let i = 0; i < dstJoints.length; i++) {
            if (!dstJoints[i] || !jointCache[i]) continue;
            const { slot, epIndex, offset, layer } = jointCache[i];
            Object.assign(dstJoints[i], { slot, epIndex, offset, layer });
        }
    }
    const dstJointByRole = new Map();
    for (const j of dstJoints) if (j) dstJointByRole.set(`${j.slot}:${j.layer}`, j);

    const targets = new Map();
    const counts = new Map();
    for (const p of target) {
        const c = p.c ?? 0;
        const n = counts.get(c) || 0;
        counts.set(c, n + 1);
        targets.set(`${c}:${n}`, p);
    }
    const used = new Set();
    const srcCounts = new Map();
    const liveLimbs = {};

    for (let i = 0; i < source.length; i++) {
        const p = source[i];
        const c = p.c ?? 0;
        const occ = srcCounts.get(c) || 0;
        srcCounts.set(c, occ + 1);
        const entries = srcLimbs.filter((l) => l.prim === p);
        let handled = false;

        if (entries.length) {
            for (const se of entries) {
                const key = `${se.slot}:${se.layer}`;
                const dl = dstLimbByRole.get(key);
                if (!dl) continue;
                const cmds = interpolate(se.cmds, dl.cmds, t);
                const m = lerpMatrix(p.m, dl.m, t);
                liveLimbs[key] = { cmds, m };
                drawPrimitive(ctx, p, { cmds, m });
                used.add(dl.key);
                handled = true;
            }
        }
        if (handled) continue;

        if (c === 102 && srcJoints[i]) {
            const info = srcJoints[i];
            const di = dstJointByRole.get(`${info.slot}:${info.layer}`);
            if (di) {
                let m = lerpMatrix(p.m, di.prim.m, t);
                const lm = liveLimbs[`${info.slot}:${info.layer}`] || liveLimbs[`${info.slot}:0`];
                if (lm) {
                    const ep = limbEndPoints(lm.cmds, lm.m)[info.epIndex];
                    const off = info.offset.map((v, k) => v + (di.offset[k] - v) * t);
                    m = m.slice();
                    m[4] = ep[0] + off[0];
                    m[5] = ep[1] + off[1];
                }
                drawPrimitive(ctx, di.prim, { m });
                used.add(di.key);
                continue;
            }
        }

        const tp = targets.get(`${c}:${occ}`);
        if (tp) {
            drawPrimitive(ctx, tp, { m: lerpMatrix(p.m, tp.m, t) });
            used.add(`${c}:${occ}`);
        } else {
            drawPrimitive(ctx, p);
        }
    }

    for (const l of dstLimbs) {
        if (!used.has(l.key)) drawPrimitive(ctx, l.prim);
    }
    for (const [key, p] of targets) {
        if (!used.has(key)) drawPrimitive(ctx, p);
    }
}

function drawSettle(ctx, fromState, fromFrame, t) {
    drawBlend(ctx, FRAMES[fromState][fromFrame], FRAMES.stand[0], t, fromState, "stand");
}

function jointRoles(frame, state) {
    return jointInfo(frame, limbInfo(frame, state), state)
        .map((j) => j && ({ slot: j.slot, epIndex: j.epIndex, offset: j.offset, layer: j.layer }));
}

function drawEnter(ctx, toState, frame, t, jointCache) {
    drawBlend(ctx, FRAMES.stand[0], FRAMES[toState][frame], t, "stand", toState, jointCache);
}

/** Draw one exact SWF frame of a state into ctx (already translated/scaled). */
export function drawPlank(ctx, state, frame) {
    const frames = FRAMES[state];
    if (!frames || !frames.length) return;
    const index = Math.max(0, Math.min(frames.length - 1, Math.floor(frame)));
    for (const prim of frames[index]) drawPrimitive(ctx, prim);
}

/**
 * Drives the Flash timeline from elapsed milliseconds. Transitions always run
 * forward: walk finishes its stride to the neutral last frame, jump runs to
 * its last frame, and only then is stand shown.
 */
export class PlankAnimator {
    constructor(state = "stand") {
        this.state = state;
        this.frame = 0;
        this.acc = 0;
        this.transition = null;
    }

    setState(next) {
        if (!(next in STATE_FRAMES)) return;
        // A settle must be allowed to finish; re-tapping a movement key must
        // not restart the walk clip and keep it looping forever.
        if (this.transition && this.transition.stage === "settle" && next !== "stand") return;
        if (next === "stand") {
            if (this.state !== "stand" && !this.transition) {
                // Experimental: morph straight from the current pose into
                // stand, without completing any of the outgoing clip.
                this.transition = {
                    state: this.state,
                    frame: this.frame,
                    target: this.frame,
                    stage: "settle",
                    t: 0,
                };
            }
            return;
        }
        if (this.state === "stand" && !this.transition) {
            this.transition = {
                stage: "enter",
                state: next,
                frame: 0,
                t: 0,
                jointCache: jointRoles(FRAMES[next][0], next),
            };
            return;
        }
        this.transition = null;
        this.state = next;
        this.frame = 0;
        this.acc = 0;
    }

    update(deltaMs) {
        if (!isFinite(deltaMs) || deltaMs <= 0) return;
        this.acc += deltaMs;
        while (this.acc >= FRAME_MS) {
            this.acc -= FRAME_MS;
            this.step();
        }
    }

    step() {
        const tr = this.transition;
        if (tr) {
            if (tr.stage === "finish") {
                if (tr.frame < tr.target) tr.frame++;
                else tr.stage = "settle";
                return;
            }
            if (tr.stage === "enter") {
                // The incoming clip plays while the stand pose eases into it,
                // so the nail/body motion is part of the animation itself.
                const count = STATE_FRAMES[tr.state] || 1;
                tr.frame = tr.state === "walk"
                    ? (tr.frame + 1) % count
                    : Math.min(tr.frame + 1, count - 1);
            }
            tr.t += 1 / SETTLE_FRAMES;
            if (tr.t >= 1) {
                if (tr.stage === "enter") {
                    this.state = tr.state;
                    this.frame = tr.frame;
                } else {
                    this.state = "stand";
                    this.frame = 0;
                }
                this.transition = null;
            }
            return;
        }
        const count = STATE_FRAMES[this.state] || 1;
        if (this.state === "walk") {
            this.frame = (this.frame + 1) % count;
        } else if (this.state === "jump") {
            this.frame = Math.min(this.frame + 1, count - 1);
        } else {
            this.frame = 0;
        }
    }

    /** The clip/frame currently visible, including an in-progress transition. */
    get visible() {
        if (this.transition) {
            const tr = this.transition;
            return { state: tr.state, frame: tr.frame ?? 0, mode: tr.stage };
        }
        return { state: this.state, frame: this.frame, mode: "play" };
    }

    draw(ctx) {
        const tr = this.transition;
        if (tr && tr.stage === "settle") {
            drawSettle(ctx, tr.state, tr.target, tr.t);
            return;
        }
        if (tr && tr.stage === "enter") {
            drawEnter(ctx, tr.state, tr.frame, tr.t, tr.jointCache);
            return;
        }
        const v = this.visible;
        drawPlank(ctx, v.state, v.frame);
    }
}
