import { frameTiming, tickFrame } from "./frame-timing.mjs";
import { renderPlayer, playerView } from "./render/player.mjs";
import { FireSystem } from "./render/fire.mjs";

export { frameTiming };

/** @type {HTMLCanvasElement} */
const can = document.getElementById("canvas");
const ctx = can.getContext("2d", { alpha: false });
if (!ctx) {
    alert("Failed to create draw context");
}

function groundY() {
    return can.height - 70;
}

function resize() {
    can.width = window.innerWidth;
    can.height = window.innerHeight;
}

// The player is only these four controlling variables; movement state lives
// in this scene, while timeline/transition state lives in the renderer.
const PLAYER_NAME = "Phim70";

const player = {
    x: 0,
    y: 0,
    walking: false,
    jumping: false,
    flipped: false,
};
let vy = 0;
let onGround = true;
let walkGrace = 0;
const keys = new Set();
const WALK_GRACE_MS = 50;

resize();
player.x = can.width / 2;
player.y = groundY();
window.addEventListener("resize", () => {
    resize();
    if (onGround) player.y = groundY();
    player.x = Math.max(30, Math.min(can.width - 30, player.x));
});

const CONTROL_KEYS = new Set([
    "a", "d", "w", "s", "f", " ", "arrowleft", "arrowright", "arrowup", "arrowdown",
]);

const fire = new FireSystem();

window.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if (CONTROL_KEYS.has(key)) event.preventDefault();
    if ((key === "w" || key === " " || key === "arrowup")
        && onGround && !event.repeat) {
        vy = -310;
        onGround = false;
    }
    keys.add(key);
});
window.addEventListener("keyup", (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());

function updatePlayer(delta) {
    const dt = Math.min(delta, 100) / 1000;
    const left = keys.has("a") || keys.has("arrowleft");
    const right = keys.has("d") || keys.has("arrowright");
    const dir = Number(right) - Number(left);

    // Keep the walk clip running through brief taps and direction swaps.
    if (dir !== 0) {
        walkGrace = WALK_GRACE_MS;
        player.flipped = dir < 0;
    } else {
        walkGrace = Math.max(0, walkGrace - delta);
    }
    player.walking = walkGrace > 0;
    player.x += dir * 150 * dt;

    if (keys.has("s") || keys.has("arrowdown")) {
        if (!onGround) vy += 900 * dt;
    }
    if (!onGround) {
        vy += 900 * dt;
        player.y += vy * dt;
        if (player.y >= groundY()) {
            player.y = groundY();
            vy = 0;
            onGround = true;
        }
    }
    player.jumping = !onGround;
    player.x = Math.max(30, Math.min(can.width - 30, player.x));
}

function frame() {
    const delta = tickFrame();
    window.requestAnimationFrame(frame);
    updatePlayer(delta);
    fire.update(delta, keys.has("f"), player.x, player.y, player.flipped ? -1 : 1);

    ctx.fillStyle = "#1b1e24";
    ctx.fillRect(0, 0, can.width, can.height);

    const floor = groundY();
    ctx.fillStyle = "#2b303a";
    ctx.fillRect(0, floor, can.width, can.height - floor);
    ctx.strokeStyle = "#4a5160";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, floor + 1);
    ctx.lineTo(can.width, floor + 1);
    ctx.stroke();

    renderPlayer(ctx, player);
    fire.draw(ctx, player.x, player.y);

    // NameHolderGraphic is attached to the player, not to the scaled clip.
    ctx.save();
    ctx.translate(Math.round(player.x), Math.round(player.y + 10));
    ctx.font = '14px "Bitstream Vera Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = "#ffffffaa";
    ctx.strokeText(PLAYER_NAME, 0, 0);
    ctx.fillStyle = "#990066";
    ctx.fillText(PLAYER_NAME, 0, 0);
    ctx.restore();

    const view = playerView(player);
    ctx.fillStyle = "#8d96a6";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("A / D — walk     W / Space — jump     S — fast fall     F — fire", 14, 12);
    ctx.fillText(
        `${view.state}  frame ${view.frame + 1}/${view.total}${view.mode === "play" ? "" : `  (${view.mode})`}`,
        14, 32,
    );

    const fps = (value) => isFinite(value) ? value.toFixed(1) : "--";
    ctx.textAlign = "right";
    ctx.fillText(`avg ${fps(frameTiming.fpsAvg)} fps`, can.width - 14, 12);
    ctx.fillText(`min ${fps(frameTiming.fpsMin)} fps`, can.width - 14, 32);
}
window.requestAnimationFrame(frame);
