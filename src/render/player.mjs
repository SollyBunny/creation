import { PlankAnimator } from "./plank-render.mjs";
import { frameTiming } from "../frame-timing.mjs";

// Foot-to-head height of the plank artwork in its own SWF pixels.
export const ART_HEIGHT = 142.5;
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

/** Draw one player at screen (x, y) with the given pixel height. */
export function renderPlayer(ctx, player, x, y, height) {
    console.log("render", x, y)
    const clip = advance(player);
    const scale = height / ART_HEIGHT;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale((player.flipped ? -1 : 1) * scale, scale);
    ctx.translate(FOOT_CENTRE[0], FOOT_CENTRE[1]);
    clip.draw(ctx);
    ctx.restore();
}
