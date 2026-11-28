import { face, fire, speech } from "./assets.mjs";
import { drawPlank, advanceFrame, PLANK_FPS, STATE_FRAMES } from "./plank-render.mjs";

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

export const frameTiming = {}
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

function draw() {

}
