// Build src/plank-data.mjs from the SWF's vector exports.
//
// Sources:
//   - FFDec frame SVGs for sprites 129 (walk), 138 (jump), 141 (stand).
//     These contain the exact per-frame placement matrices and baked colours.
//   - old/decomp/morphshapes/*.svg for the morph start/end paths.
//
// No raster images are read.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const swf = path.join(root, "old/decomp/scripts/_assets/assets.swf");
const morphDir = path.join(root, "old/decomp/morphshapes");
const frameDir = path.join(os.tmpdir(), "opencode-plank-frames");
const output = path.join(root, "src/plank-data.mjs");

fs.rmSync(frameDir, { recursive: true, force: true });
fs.mkdirSync(frameDir, { recursive: true });
execFileSync("ffdec", [
    "-format", "sprite:svg",
    "-selectid", "129,138,141",
    "-export", "sprite", frameDir, swf,
], { stdio: "pipe" });

const IDENTITY = [1, 0, 0, 1, 0, 0];

function attrs(tag) {
    const out = {};
    for (const m of tag.matchAll(/([-\w:]+)="([^"]*)"/g)) out[m[1]] = m[2];
    return out;
}

function matrix(str) {
    if (!str) return IDENTITY.slice();
    const m = str.match(/matrix\(([^)]*)\)/);
    if (!m) return IDENTITY.slice();
    return m[1].split(",").map(Number);
}

function multiply(p, m) {
    return [
        p[0] * m[0] + p[2] * m[1],
        p[1] * m[0] + p[3] * m[1],
        p[0] * m[2] + p[2] * m[3],
        p[1] * m[2] + p[3] * m[3],
        p[0] * m[4] + p[2] * m[5] + p[4],
        p[1] * m[4] + p[3] * m[5] + p[5],
    ];
}

function apply(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function numbers(d) {
    return (d.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number);
}

function ratio(d0, d1, frame) {
    const a = numbers(d0), b = numbers(d1), f = numbers(frame);
    for (let i = 0; i < Math.min(a.length, b.length, f.length); i++) {
        if (Math.abs(b[i] - a[i]) > 1e-6) {
            const t = (f[i] - a[i]) / (b[i] - a[i]);
            return Math.max(0, Math.min(1, t));
        }
    }
    return 0;
}

function color(value, opacity = 1) {
    if (!value || value === "none") return null;
    if (value.startsWith("#")) {
        const hex = value.slice(1);
        const n = parseInt(hex.length === 3
            ? hex.split("").map((c) => c + c).join("")
            : hex, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255, opacity];
    }
    return null;
}

// --- exact morph ratios from the SWF timeline ----------------------------
// FFDec rounds SVG path coordinates to two decimals, which makes ratios
// inferred from the SVG paths approximate. The SWF stores them as 16.16
// fixed point in ratio-only PlaceObject2 tags (flags 0x11: move + ratio).

const dump = execFileSync("ffdec", ["-dumpSWF", swf], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
});

function spriteRatios(spriteId) {
    const lines = dump.split("\n");
    const start = lines.findIndex((l) => l.includes(`DefineSprite (chid: ${spriteId})`));
    if (start < 0) throw new Error(`sprite ${spriteId} not found in SWF dump`);
    const section = [];
    for (let i = start + 1; i < lines.length; i++) {
        const after = lines[i].slice(lines[i].indexOf(":") + 1);
        const spaces = after.match(/^\s*/)[0].length;
        if (spaces <= 4 && /^\s+\d+\./.test(after)) break;
        section.push(lines[i]);
    }

    const charAtDepth = new Map();
    const ratioAtDepth = new Map();
    const frames = [];
    for (const line of section) {
        if (line.includes("ShowFrame")) {
            const snapshot = {};
            for (const [depth, id] of charAtDepth) {
                if (morphIds.has(String(id))) {
                    snapshot[id] = (ratioAtDepth.get(depth) || 0) / 65536;
                }
            }
            frames.push(snapshot);
            continue;
        }
        if (line.includes("RemoveObject2")) {
            const d = line.match(/dpt:\s*(\d+)/);
            if (d) {
                charAtDepth.delete(Number(d[1]));
                ratioAtDepth.delete(Number(d[1]));
            }
            continue;
        }
        if (!line.includes("PlaceObject2")) continue;
        const bytes = line.match(/tagId=\s*26 len=\s*\d+\s+((?:[0-9a-f]{2}\s*)+)/);
        if (!bytes) continue;
        const b = bytes[1].trim().split(/\s+/).map((x) => parseInt(x, 16));
        if (b.length < 4) continue;
        const flags = b[0], depth = b[1] | (b[2] << 8);
        if (flags & 0x02) {
            charAtDepth.set(depth, b[3] | (b[4] << 8));
            ratioAtDepth.delete(depth);
        }
        if (flags & 0x10) {
            ratioAtDepth.set(depth, b[3] | (b[4] << 8));
        }
    }
    return frames;
}

// --- morph endpoints ------------------------------------------------------

const morphs = {};
for (const file of fs.readdirSync(morphDir)) {
    if (!file.endsWith(".svg")) continue;
    const svg = fs.readFileSync(path.join(morphDir, file), "utf8");
    const anim = svg.match(/<animate attributeName="d"[^>]*values="([^"]*)"/);
    if (!anim) continue;
    const [d0, d1] = anim[1].split(";");
    morphs[path.basename(file, ".svg")] = { d0, d1 };
}
const morphIds = new Set(Object.keys(morphs));

// --- frame parsing --------------------------------------------------------

const PATH_LIST = [];
const PATH_INDEX = new Map();
function pathId(d) {
    if (!PATH_INDEX.has(d)) {
        PATH_INDEX.set(d, PATH_LIST.length);
        PATH_LIST.push(d);
    }
    return PATH_INDEX.get(d);
}

function parseDefs(svg) {
    const defs = new Map();
    const gradients = new Map();
    for (const m of svg.matchAll(/<g\b([^>]*)>([\s\S]*?)<\/g>/g)) {
        const a = attrs(m[1]);
        if (!a.id) continue;
        const children = [];
        for (const u of m[2].matchAll(/<use\b[^>]*\/>/g)) {
            children.push({ kind: "use", a: attrs(u[0]) });
        }
        for (const p of m[2].matchAll(/<path\b[^>]*\/>/g)) {
            children.push({ kind: "path", a: attrs(p[0]) });
        }
        defs.set(a.id, children);
    }
    for (const m of svg.matchAll(/<linearGradient\b([^>]*)>([\s\S]*?)<\/linearGradient>/g)) {
        const a = attrs(m[1]);
        if (!a.id) continue;
        const tm = matrix(a.gradientTransform);
        const x1 = Number(a.x1) || 0, y1 = Number(a.y1) || 0;
        const x2 = Number(a.x2) || 0, y2 = Number(a.y2) || 0;
        const [gx0, gy0] = apply(tm, x1, y1);
        const [gx1, gy1] = apply(tm, x2, y2);
        const stops = [];
        for (const s of m[2].matchAll(/<stop\b[^>]*\/>/g)) {
            const sa = attrs(s[0]);
            stops.push([
                Number(sa.offset) || 0,
                color(sa["stop-color"]),
                Number(sa["stop-opacity"] ?? 1),
            ]);
        }
        gradients.set(a.id, { x0: gx0, y0: gy0, x1: gx1, y1: gy1, stops });
    }
    return { defs, gradients };
}

function framePrimitives(svg, ratios) {
    const { defs, gradients } = parseDefs(svg);
    const out = [];

    function emitPath(a, m, morphId, char) {
        const d = a.d || "";
        if (!d) return;
        const prim = { m, p: pathId(d) };
        if (char) prim.c = Number(char);
        if (morphId && morphs[morphId]) {
            prim.k = "morph";
            prim.id = morphId;
            prim.r = ratios[morphId] ?? ratio(morphs[morphId].d0, morphs[morphId].d1, d);
        } else {
            prim.k = "shape";
        }
        if (a.fill === "none" || !a.fill) {
            // stroke only
        } else if (a.fill.startsWith("url(#")) {
            const g = gradients.get(a.fill.slice(5, -1));
            if (g) prim.g = g;
        } else {
            prim.f = color(a.fill, Number(a["fill-opacity"] ?? 1));
        }
        if (a.stroke && a.stroke !== "none") {
            prim.s = {
                c: color(a.stroke, Number(a["stroke-opacity"] ?? 1)),
                w: Number(a["stroke-width"] ?? 1),
            };
        }
        if (a["fill-rule"]) prim.rule = a["fill-rule"];
        out.push(prim);
    }

    function resolve(a, parent, parentChar) {
        const href = a["xlink:href"];
        if (!href || !href.startsWith("#")) return;
        const id = href.slice(1);
        const charId = a["ffdec:characterId"];
        if (charId === "107") return; // player name text
        const m = multiply(parent, matrix(a.transform));
        const children = defs.get(id);
        if (!children) return;
        if (charId && morphs[charId] && children.length === 1 && children[0].kind === "path") {
            emitPath(children[0].a, m, charId, charId);
            return;
        }
        for (const child of children) {
            if (child.kind === "use") resolve(child.a, m, charId || parentChar);
            else emitPath(child.a, m, null, charId);
        }
    }

    // The outer <g> is FFDec's preview offset; discard it so all states
    // share the SWF's own coordinate space.
    const outer = svg.match(/<g\b[^>]*>([\s\S]*?)<\/g>/);
    if (!outer) return out;
    for (const u of outer[1].matchAll(/<use\b[^>]*\/>/g)) resolve(attrs(u[0]), IDENTITY);
    return out;
}

const STATES = [
    ["stand", 141, 1],
    ["walk", 129, 17],
    ["jump", 138, 16],
];

const FRAMES = {};
for (const [name, sprite, count] of STATES) {
    const dir = path.join(frameDir, `DefineSprite_${sprite}_symbol${sprite}`);
    const ratios = spriteRatios(sprite);
    FRAMES[name] = [];
    for (let i = 1; i <= count; i++) {
        const svg = fs.readFileSync(path.join(dir, `${i}.svg`), "utf8");
        FRAMES[name].push(framePrimitives(svg, ratios[i - 1] || {}));
    }
}

const body = `// Generated by tools/build-plank-data.mjs from the SWF vector exports.
// Path coordinates are absolute SWF pixels; matrices are CSS-style [a,b,c,d,e,f].

export const PLANK_FPS = 30;
export const STATE_FRAMES = { stand: 1, walk: 17, jump: 16 };

export const PATHS = ${JSON.stringify(PATH_LIST)};

export const MORPHS = ${JSON.stringify(morphs)};

export const FRAMES = ${JSON.stringify(FRAMES)};
`;
fs.writeFileSync(output, body);
console.log(`Wrote ${output} (${(body.length / 1024).toFixed(1)} KB)`);
for (const [name] of STATES) {
    console.log(`${name}: ${FRAMES[name].length} frames, ${FRAMES[name][0].length} primitives in frame 1`);
}
