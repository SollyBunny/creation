export const frameTiming = {} as {
  dt: number;
  timeNow: number;
  deltaRender: number;
  deltaRenderGl: number;
  deltaUpdate: number;
  deltaStep: number;
  windowLastReset: number;
  windowFrames: number;
  windowMaxDelta: number;
  fpsAvg: number;
  fpsMin: number;
};

export function tickFrame() {
  const now = performance.now();
  frameTiming.dt =
    frameTiming.timeNow === undefined ? 0 : now - frameTiming.timeNow;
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
  frameTiming.windowMaxDelta = Math.max(
    frameTiming.dt,
    frameTiming.windowMaxDelta || 0,
  );
  frameTiming.windowFrames = (frameTiming.windowFrames || 0) + 1;

  frameTiming.dt = Math.min(frameTiming.dt, 1000 / 5);
  return frameTiming.dt;
}
