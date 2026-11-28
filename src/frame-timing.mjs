// Shared frame clock. Browsers call requestAnimationFrame at an unknown
// rate, so all animation is driven by elapsed milliseconds from this module.

export const frameTiming = {};

export function tickFrame() {
    frameTiming.timeLast = frameTiming.timeNow ?? performance.now();
    frameTiming.timeNow = performance.now();
    frameTiming.delta = frameTiming.timeNow - frameTiming.timeLast;

    if (frameTiming.windowLastReset === undefined) {
        frameTiming.windowLastReset = frameTiming.timeNow;
    }
    const secondsSinceLastReset =
        (frameTiming.timeNow - frameTiming.windowLastReset) / 1000;
    if (secondsSinceLastReset >= 1) {
        if (isFinite(secondsSinceLastReset)) {
            frameTiming.fpsAvg = frameTiming.windowFrames / secondsSinceLastReset;
            frameTiming.fpsMin = 1000 / frameTiming.windowMaxDelta;
        }
        frameTiming.windowMaxDelta = 0;
        frameTiming.windowFrames = 0;
        frameTiming.windowLastReset = frameTiming.timeNow;
    }
    frameTiming.windowMaxDelta = Math.max(frameTiming.delta, frameTiming.windowMaxDelta || 0);
    frameTiming.windowFrames = (frameTiming.windowFrames || 0) + 1;

    // A tab returning from background must not skip hundreds of SWF frames.
    frameTiming.delta = Math.min(frameTiming.delta, 1000 / 5);
    return frameTiming.delta;
}
