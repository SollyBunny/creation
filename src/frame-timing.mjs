/**
 * @type {{ delta: number, deltaRender, deltaRenderGl, deltaUpdate, deltaStep, windowLastReset: number, windowFrames: number, windowMaxDelta: number, fpsAvg: number, fpsMin: number }}
 */
export const frameTiming = {};

export function tickFrame() {
    const now = performance.now();
    frameTiming.delta = frameTiming.timeNow === undefined ? 0 : now - frameTiming.timeNow;
    frameTiming.timeNow = now;

    if (frameTiming.windowLastReset === undefined) {
        frameTiming.windowLastReset = now;
    }
    const secondsSinceLastReset = (now - frameTiming.windowLastReset) / 1000;
    if (secondsSinceLastReset >= 1) {
        if (isFinite(secondsSinceLastReset)) {
            frameTiming.fpsAvg = frameTiming.windowFrames / secondsSinceLastReset;
            frameTiming.fpsMin = 1000 / frameTiming.windowMaxDelta;
        }
        frameTiming.windowMaxDelta = 0;
        frameTiming.windowFrames = 0;
        frameTiming.windowLastReset = now;
    }
    frameTiming.windowMaxDelta = Math.max(frameTiming.delta, frameTiming.windowMaxDelta || 0);
    frameTiming.windowFrames = (frameTiming.windowFrames || 0) + 1;

    frameTiming.delta = Math.min(frameTiming.delta, 1000 / 5);
    return frameTiming.delta;
}
