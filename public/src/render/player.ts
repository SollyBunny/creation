import { PlankAnimator } from "./plank-render.mjs";
import { ZAP_ORIGINS } from "./zap-origin-data.ts";
import { frameTiming } from "../frame-timing.ts";
import { BLOCK_SIZE } from "../world.ts";
import { type Player } from "../player.ts";

// Foot-to-head height of the plank artwork in its own SWF pixels.
export const ART_HEIGHT = 142.5;
const FOOT_CENTRE = [12, 0];

const animators: WeakMap<Player, PlankAnimator> = new WeakMap();

function animatorFor(player: Player) {
    let clip = animators.get(player);
    if (!clip) {
        clip = new PlankAnimator();
        animators.set(player, clip);
    }
    return clip;
}

function desiredState(player: Player) {
    if (player.jumping) return "jump";
    if (player.walking) return "walk";
    return "stand";
}

function advance(player: Player) {
    const clip = animatorFor(player);
    const next = desiredState(player);
    const current = clip.transition
        ? (clip.transition.stage === "settle" ? "stand" : clip.transition.state)
        : clip.state;
    if (next !== current) clip.setState(next);
    clip.update(frameTiming.dt ?? 0);
    return clip;
}

/** Draw one player at screen (x, y) with the given pixel height. */
export function renderPlayer(ctx: CanvasRenderingContext2D, player: Player, x: number, y: number, height: number) {
    const clip = advance(player);
    const scale = height / ART_HEIGHT;

    // §2C§() starts the zap at the plank's nail.head marker, measured from the
    // state graphic's origin (the player object's anchor), not from the foot
    // centre this renderer pins to (x, y). Keep that point for the effect
    // system (one frame stale is fine — pointer events fire between renders).
    const visible = clip.visible;
    const nail = ZAP_ORIGINS[visible.state]?.[visible.frame] ?? ZAP_ORIGINS.stand[0];
    player.zapOrigin = {
        x: (player.flipped ? 1 : -1) * nail[0] * scale / BLOCK_SIZE,
        y: nail[1] * scale / BLOCK_SIZE,
    };

    ctx.save();
    ctx.translate(x, y);
    ctx.scale((player.flipped ? -1 : 1) * scale, scale);
    ctx.translate(FOOT_CENTRE[0], FOOT_CENTRE[1]);
    clip.draw(ctx);
    ctx.restore();
}
