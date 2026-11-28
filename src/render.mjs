import { PlankAnimator, PLANK_FPS, STATE_FRAMES } from "./plank-render.mjs";

/** @type {HTMLCanvasElement} */
const can = document.getElementById("canvas");
const ctx = can.getContext("2d", { alpha: false });
if (!ctx) {
    alert("Failed to create draw context");
}

function resize() {
    can.width = window.innerWidth;
    can.height = window.innerHeight;
}
resize();
window.addEventListener("resize", resize);

export const frameTiming = {};
frameTiming.timeNow = performance.now();
frameTiming.windowMaxDelta = 0;
frameTiming.windowFrames = 0;
frameTiming.windowLastReset = frameTiming.timeNow;
function frame() {
    frameTiming.timeLast = frameTiming.timeNow;
    frameTiming.timeNow = performance.now();
    frameTiming.delta = frameTiming.timeNow - frameTiming.timeLast;

    const secondsSinceLastReset = (frameTiming.timeNow - frameTiming.windowLastReset) / 1000;
    if (secondsSinceLastReset >= 1) {
        if (isFinite(secondsSinceLastReset)) {
            frameTiming.fpsAvg = frameTiming.windowFrames / secondsSinceLastReset;
            frameTiming.fpsMin = 1000 / frameTiming.windowMaxDelta;
        }
        frameTiming.windowMaxDelta = 0;
        frameTiming.windowFrames = 0;
        frameTiming.windowLastReset = frameTiming.timeNow;
    }
    frameTiming.windowMaxDelta = Math.max(frameTiming.delta, frameTiming.windowMaxDelta);
    frameTiming.windowFrames += 1;

    frameTiming.delta = Math.min(frameTiming.delta, 1000 / 5);

    window.requestAnimationFrame(frame);
    draw(frameTiming.delta);
}
window.requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// Demo: three isolated states and a fourth panel that cycles the transitions.
// All timelines advance from elapsed milliseconds, never from rAF tick count.
// ---------------------------------------------------------------------------

const anims = {
    stand: new PlankAnimator("stand"),
    walk: new PlankAnimator("walk"),
    jump: new PlankAnimator("stand"),
    transitions: new PlankAnimator("stand"),
};

let jumpPhase = "stand";
let jumpTime = 0;
let walkPhase = "stand";
let walkTime = 0;

function driveDemo(delta) {
    for (const anim of Object.values(anims)) anim.update(delta);

    // Jump panel: stand → jump up and down → settle back to stand.
    jumpTime += delta;
    const ja = anims.jump;
    if (jumpPhase === "stand" && jumpTime >= 900) {
        ja.setState("jump");
        jumpPhase = "jump";
        jumpTime = 0;
    } else if (jumpPhase === "jump"
        && ja.state === "jump" && ja.frame === STATE_FRAMES.jump - 1
        && jumpTime >= 350) {
        ja.setState("stand");
        jumpPhase = "settle";
        jumpTime = 0;
    } else if (jumpPhase === "settle" && !ja.transition && jumpTime >= 500) {
        jumpPhase = "stand";
        jumpTime = 0;
    }

    // Transition panel: stand → walk → settle back to stand.
    walkTime += delta;
    const wa = anims.transitions;
    if (walkPhase === "stand" && walkTime >= 900) {
        wa.setState("walk");
        walkPhase = "walk";
        walkTime = 0;
    } else if (walkPhase === "walk" && walkTime >= 1800) {
        wa.setState("stand");
        walkPhase = "settle";
        walkTime = 0;
    } else if (walkPhase === "settle" && !wa.transition && walkTime >= 500) {
        walkPhase = "stand";
        walkTime = 0;
    }
}

function panelRects() {
    const cols = can.width >= 900 ? 2 : 1;
    const rows = Math.ceil(4 / cols);
    const pad = 14;
    const gap = 12;
    const w = (can.width - pad * 2 - gap * (cols - 1)) / cols;
    const h = (can.height - pad * 2 - gap * (rows - 1)) / rows;
    const rects = [];
    for (let i = 0; i < 4; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        rects.push({ x: pad + c * (w + gap), y: pad + r * (h + gap), w, h });
    }
    return rects;
}

function drawPanel(rect, title, anim) {
    ctx.fillStyle = "#262a33";
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeStyle = "#3d4350";
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);

    ctx.fillStyle = "#e8ebf0";
    ctx.font = "bold 15px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(title, rect.x + 14, rect.y + 12);

    const v = anim.visible;
    ctx.fillStyle = "#8d96a6";
    ctx.font = "12px sans-serif";
    ctx.fillText(
        v.mode === "enter" ? `stand → ${anim.transition.state}  entering`
            : v.mode === "settle" ? `${v.state} → stand  settling`
                : `${v.state}  frame ${v.frame + 1}/${STATE_FRAMES[v.state]}`,
        rect.x + 14, rect.y + 34,
    );

    const floor = rect.y + rect.h - 34;
    ctx.strokeStyle = "#4a5160";
    ctx.beginPath();
    ctx.moveTo(rect.x + 12, floor + 0.5);
    ctx.lineTo(rect.x + rect.w - 12, floor + 0.5);
    ctx.stroke();

    const scale = Math.min(1.5, (rect.h - 90) / 175, (rect.w - 40) / 125);
    ctx.save();
    ctx.translate(rect.x + rect.w / 2, floor);
    ctx.scale(scale, scale);
    ctx.translate(12, -5);
    anim.draw(ctx);
    ctx.restore();
}

function draw(delta) {
    driveDemo(delta);

    ctx.fillStyle = "#1b1e24";
    ctx.fillRect(0, 0, can.width, can.height);

    const rects = panelRects();
    drawPanel(rects[0], "STAND", anims.stand);
    drawPanel(rects[1], "WALK — 17 frames, loops", anims.walk);
    drawPanel(rects[2], "JUMP TRANSITION — stand → jump → stand", anims.jump);
    drawPanel(rects[3], "WALK TRANSITION — stand → walk → stand", anims.transitions);

    ctx.fillStyle = "#6f7887";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    const fps = isFinite(frameTiming.fpsAvg) ? frameTiming.fpsAvg.toFixed(1) : "--";
    ctx.fillText(`${PLANK_FPS} SWF fps  ·  display ${fps} fps`, can.width - 14, can.height - 6);
}
