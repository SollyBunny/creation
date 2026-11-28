import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { renderPlayer, playerView } from "./player-render.mjs";

export { frameTiming };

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

function frame() {
    const delta = tickFrame();
    window.requestAnimationFrame(frame);
    draw(delta);
}
window.requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// Demo: three isolated states and two transition loops. Every player is just
// { x, y, walking, jumping, flipped }; all animation state lives in the
// renderer, driven by elapsed time from the shared clock.
// ---------------------------------------------------------------------------

function makePlayer() {
    return { x: 0, y: 0, walking: false, jumping: false, flipped: false };
}

const players = {
    stand: makePlayer(),
    walk: makePlayer(),
    jump: makePlayer(),
    transitions: makePlayer(),
};
players.walk.walking = true;

let jumpPhase = "stand";
let jumpTime = 0;
let walkPhase = "stand";
let walkTime = 0;

function driveDemo(delta) {
    jumpTime += delta;
    const jp = players.jump;
    if (jumpPhase === "stand" && jumpTime >= 900) {
        jp.jumping = true;
        jumpPhase = "jump";
        jumpTime = 0;
    } else if (jumpPhase === "jump" && jumpTime >= 900) {
        jp.jumping = false;
        jumpPhase = "stand";
        jumpTime = 0;
    }

    walkTime += delta;
    const wp = players.transitions;
    if (walkPhase === "stand" && walkTime >= 900) {
        wp.walking = true;
        walkPhase = "walk";
        walkTime = 0;
    } else if (walkPhase === "walk" && walkTime >= 1800) {
        wp.walking = false;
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

function drawPanel(rect, title, player) {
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

    const view = playerView(player);
    ctx.fillStyle = "#8d96a6";
    ctx.font = "12px sans-serif";
    ctx.fillText(
        view.mode === "enter" ? `stand → ${view.state}  entering`
            : view.mode === "settle" ? `${view.state} → stand  settling`
                : `${view.state}  frame ${view.frame + 1}/${view.total}`,
        rect.x + 14, rect.y + 34,
    );

    const floor = rect.y + rect.h - 34;
    ctx.strokeStyle = "#4a5160";
    ctx.beginPath();
    ctx.moveTo(rect.x + 12, floor + 0.5);
    ctx.lineTo(rect.x + rect.w - 12, floor + 0.5);
    ctx.stroke();

    const zoom = Math.min(2.6, (rect.h - 90) / 70, (rect.w - 40) / 62);
    ctx.save();
    ctx.translate(rect.x + rect.w / 2, floor);
    ctx.scale(zoom, zoom);
    renderPlayer(ctx, player);
    ctx.restore();
}

function draw() {
    driveDemo(frameTiming.delta ?? 0);

    ctx.fillStyle = "#1b1e24";
    ctx.fillRect(0, 0, can.width, can.height);

    const rects = panelRects();
    drawPanel(rects[0], "STAND", players.stand);
    drawPanel(rects[1], "WALK — 17 frames, loops", players.walk);
    drawPanel(rects[2], "JUMP TRANSITION — stand → jump → stand", players.jump);
    drawPanel(rects[3], "WALK TRANSITION — stand → walk → stand", players.transitions);

    ctx.fillStyle = "#6f7887";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    const fps = isFinite(frameTiming.fpsAvg) ? frameTiming.fpsAvg.toFixed(1) : "--";
    ctx.fillText(`30 SWF fps  ·  display ${fps} fps`, can.width - 14, can.height - 6);
}
