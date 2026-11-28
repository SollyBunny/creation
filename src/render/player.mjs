// Player-facing renderer. Callers only supply the four controlling variables:
//   x, y       - feet bottom centre in canvas pixels
//   walking    - move left/right held
//   jumping    - jump held / airborne
//   flipped    - face left
//
// Everything else (timeline position, transitions, facing) is internal state
// kept per player object, so several players can be drawn independently.

import { PlankAnimator, STATE_FRAMES } from "../plank-render.mjs";
import { frameTiming } from "../frame-timing.mjs";

const PLAYER_SCALE = 0.5;
const FOOT_CENTRE = [12, 0];

const animators = new WeakMap();

function animatorFor(player) {
    let clip = animators.get(player);
    if (!clip) {
        clip = new PlankAnimator("stand");
        animators.set(player, clip);
    }
    return clip;
}

function desiredState(player) {
    if (player.jumping) return "jump";
    if (player.walking) return "walk";
    return "stand";
}

function advance(player) {
    const clip = animatorFor(player);
    const next = desiredState(player);
    const current = clip.transition
        ? (clip.transition.stage === "settle" ? "stand" : clip.transition.state)
        : clip.state;
    if (next !== current) clip.setState(next);
    clip.update(frameTiming.delta ?? 0);
    return clip;
}

/** Describe the timeline currently being drawn (for labels/debugging). */
export function playerView(player) {
    const clip = animatorFor(player);
    const v = clip.visible;
    return {
        state: v.state,
        frame: v.frame,
        mode: v.mode,
        total: STATE_FRAMES[v.state] || 1,
    };
}

/**
 * Draw one player. `player` is a plain object { x, y, walking, jumping,
 * flipped }; frame time comes from the shared clock.
 */
export function renderPlayer(ctx, player) {
    const clip = advance(player);
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.scale((player.flipped ? -1 : 1) * PLAYER_SCALE, PLAYER_SCALE);
    ctx.translate(FOOT_CENTRE[0], FOOT_CENTRE[1]);
    clip.draw(ctx);
    ctx.restore();
}
