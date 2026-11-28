import { plank, face, fire, speech } from "./assets.mjs";
import { FACE_TRANSFORMS } from "./face-data.mjs";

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
window.requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// Plank avatar
//
// The player graphic (`§;J§.§<5§`) keeps three MovieClips: stand (1 frame),
// walk (17 frames, looping) and jump (16 frames, stopping on the last one).
// They are played at 30 fps and scaled by 0.5, with scaleX negated when the
// plank faces left. The frame images below are exports of those timelines.
//
// The face is deliberately NOT part of the frame drawing: the original puts
// an avatar Bitmap inside `body.face`, so we cover the baked-in face and draw
// the face image separately with the exact transform it has in that frame.
// That makes it replaceable with any image.
// ---------------------------------------------------------------------------

const FPS = 30;
const FRAME_MS = 1000 / FPS;
const PLAYER_SCALE = 0.5;

const STATES = {
    stand: { frames: plank.stand, origin: plank.origin.stand, loop: true },
    walk: { frames: plank.walk, origin: plank.origin.walk, loop: true },
    jump: { frames: plank.jump, origin: plank.origin.jump, loop: false },
};

function ready(img) {
    return img && img.complete && img.naturalWidth > 0;
}

function advanceAnimation(player, delta) {
    if (player.animState !== player.state) {
        player.animState = player.state;
        player.animFrame = 0;
        player.animTime = 0;
    }
    const def = STATES[player.state] || STATES.stand;
    player.animTime += delta;
    const steps = Math.floor(player.animTime / FRAME_MS);
    if (steps > 0) {
        player.animTime -= steps * FRAME_MS;
        player.animFrame = def.loop
            ? (player.animFrame + steps) % def.frames.length
            : Math.min(player.animFrame + steps, def.frames.length - 1);
    }
}

function renderPlayer(player) {
    const def = STATES[player.state] || STATES.stand;
    const index = player.animFrame || 0;
    const img = def.frames[index] || def.frames[0];

    ctx.save();
    ctx.translate(player.x, player.y);
    // scaleX = ±scale, scaleY = scale in the original's `setState`.
    ctx.scale(PLAYER_SCALE * (player.facing < 0 ? -1 : 1), PLAYER_SCALE);

    if (ready(img)) {
        ctx.drawImage(img, -def.origin[0], -def.origin[1]);
    }

    // `body.face` transform for this frame, recovered from the SWF.
    const t = (FACE_TRANSFORMS[player.state] || FACE_TRANSFORMS.stand)[index] ||
        FACE_TRANSFORMS.stand[0];
    ctx.save();
    ctx.transform(t[0], t[1], t[2], t[3], t[4], t[5]);
    // Hide the face that came baked into the exported frame. The original
    // face graphic is an opaque #ffffcc rectangle, so this matches exactly.
    ctx.fillStyle = "#ffffcc";
    ctx.fillRect(-1, -1, 42, 42);
    const faceImg = player.face || face;
    if (ready(faceImg)) {
        ctx.drawImage(faceImg, 0, 0, 40, 40);
    }
    ctx.restore();

    ctx.restore();

    // NameHolderGraphic is attached to the player, not to the scaled clip.
    if (player.name) {
        ctx.save();
        ctx.translate(Math.round(player.x), Math.round(player.y + 10));
        ctx.font = '14px "Bitstream Vera Sans", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.lineJoin = "round";
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#ffffff";
        ctx.strokeText(player.name, 0, 0);
        ctx.fillStyle = "#97264D";
        ctx.fillText(player.name, 0, 0);
        ctx.restore();
    }
}

// ---------------------------------------------------------------------------
// Fire follows `player.fire` (is F pressed). The master animation runs:
//   height 0,  opacity 0   ->   full height, opacity 0.8   ->   height 0, opacity 0
// Every animation frame creates one particle carrying that frame's height and
// opacity. Particles have no animation of their own - they are static
// snapshots made at different heights, and are simply removed when old.
// ---------------------------------------------------------------------------

const FIRE_OPACITY = 0.3;
const FIRE_FADE_MS = 200;
const FIRE_FRAME_MS = FRAME_MS * 3;
const FIRE_PARTICLE_LIFE = 500;

const particles = [];
let fireFrameAcc = 0;

// Master animation state, driven only by the player.fire boolean.
function masterFire(player, delta) {
    if (player.fire && player.firePhase === "off") {
        player.firePhase = "in";
        player.fireT = 0;
    } else if (!player.fire && (player.firePhase === "in" || player.firePhase === "on")) {
        player.firePhase = "out";
        player.fireT = FIRE_FADE_MS;
    }

    if (player.firePhase === "in") {
        player.fireT += delta;
        if (player.fireT >= FIRE_FADE_MS) {
            player.fireT = FIRE_FADE_MS;
            player.firePhase = "on";
        }
    } else if (player.firePhase === "out") {
        player.fireT -= delta;
        if (player.fireT <= 0) {
            player.fireT = 0;
            player.firePhase = "off";
        }
    }
}

function updateFire(player, delta) {
    masterFire(player, delta);

    if (player.firePhase === "off") {
        fireFrameAcc = 0;
    } else {
        const k = player.fireT / FIRE_FADE_MS;
        fireFrameAcc += delta;
        while (fireFrameAcc >= FIRE_FRAME_MS) {
            fireFrameAcc -= FIRE_FRAME_MS;
            particles.push({
                x: (player.facing < 0 ? 1 : -1) * Math.random() * 10,
                mirror: Math.random() > 0.5 ? -1 : 1,
                height: k,                    // height of this master frame
                opacity: FIRE_OPACITY * k,    // opacity of this master frame
                age: 0,
            });
        }
    }

    for (let i = particles.length - 1; i >= 0; i--) {
        particles[i].age += delta;
        if (particles[i].age >= FIRE_PARTICLE_LIFE) particles.splice(i, 1);
    }
}

function renderFire(player) {
    for (const p of particles) {
        // Each particle also cycles through the five available flame frames.
        const img = fire[Math.floor(p.age / FIRE_FRAME_MS) % fire.length];
        if (!ready(img)) continue;
        ctx.save();
        ctx.translate(player.x + p.x, player.y);
        ctx.scale(p.mirror, p.height);
        ctx.globalAlpha = p.opacity;
        ctx.drawImage(img, -img.width / 2, -img.height);
        ctx.restore();
    }
}

// `showSpeech()` adds a SpeechGraphic at (x, y - 65) and removes it after
// clamp(2 + text.length * 0.075, 2, 10) seconds. The bubble always uses the
// same anchor and is never flipped with the plank.
function say(player, text) {
    const seconds = Math.max(2, Math.min(10, 2 + text.length * 0.075));
    player.speech = { text, expires: performance.now() + seconds * 1000 };
}

function renderSpeech(player) {
    const bubble = player.speech;
    if (!bubble) return;
    if (performance.now() > bubble.expires) {
        player.speech = null;
        return;
    }
    if (!ready(speech)) return;

    const bx = Math.round(player.x - speech.width / 2);
    const by = Math.round(player.y - 65 - speech.height);
    ctx.save();
    ctx.translate(bx, by);
    ctx.drawImage(speech, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.font = '16px "Bitstream Vera Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const words = bubble.text.split(" ");
    const lines = [];
    let line = "";
    for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width > speech.width - 30 && line) {
            lines.push(line);
            line = word;
        } else {
            line = next;
        }
    }
    if (line) lines.push(line);
    lines.forEach((text, i) => {
        ctx.fillText(text, speech.width / 2, 28 + i * 20);
    });
    ctx.restore();
}

// ---------------------------------------------------------------------------
// Minimal controller so the walk/jump timelines can be exercised.
// A/D or arrows walk, W/Up/Space jump, F plays the fire animation, S speaks.
// ---------------------------------------------------------------------------

const keys = new Set();
window.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    keys.add(key);
    if (key.startsWith("arrow") || key === " ") event.preventDefault();
    if (key === "s" && !event.repeat) say(player, "Hello from Creation!");
});
window.addEventListener("keyup", (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());

function groundY() {
    return can.height - 60;
}

const player = {
    name: "Phim70",
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    facing: 1,
    state: "stand",
    onGround: true,
    fire: false,
    firePhase: "off",
    fireT: 0,
    speech: null,
    face: null,
    animState: null,
    animFrame: 0,
    animTime: 0,
};
player.x = can.width / 2;
player.y = groundY();

function updatePlayer(delta) {
    const t = delta / (1000 / 60);
    const left = keys.has("a") || keys.has("arrowleft");
    const right = keys.has("d") || keys.has("arrowright");
    const up = keys.has("w") || keys.has("arrowup") || keys.has(" ");
    const dir = Number(right) - Number(left);

    if (dir !== 0) {
        player.vx += dir * 0.5 * t;
        player.facing = dir;
    } else {
        player.vx *= Math.pow(0.85, t);
    }
    player.vx = Math.max(-4.9, Math.min(4.9, player.vx));

    if (up && player.onGround) {
        player.vy = -8;
        player.onGround = false;
    }
    if (!player.onGround) {
        player.vy = Math.min(10, player.vy + 0.4 * t);
    }

    player.x = Math.max(20, Math.min(can.width - 20, player.x + player.vx * t));
    player.y += player.vy * t;
    if (player.y >= groundY()) {
        player.y = groundY();
        player.vy = 0;
        player.onGround = true;
    }

    // Hysteresis so the walk/stand switch doesn't chatter at slow speeds.
    const speed = Math.abs(player.vx);
    if (!player.onGround) player.state = "jump";
    else if (player.state === "walk" ? speed > 0.25 : speed > 0.6) player.state = "walk";
    else player.state = "stand";

    player.fire = keys.has("f");

    advanceAnimation(player, delta);
    updateFire(player, delta);
}

function draw(delta = 1000 / 60) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, can.width, can.height);

    ctx.fillStyle = "#dddddd";
    ctx.fillRect(0, groundY(), can.width, can.height - groundY());

    updatePlayer(delta);
    renderPlayer(player);
    renderFire(player);
    renderSpeech(player);

    if (frameTiming.fpsAvg !== undefined) {
        ctx.fillStyle = "black"
        ctx.textBaseline = "top"
        ctx.font = '24px "Insignia LT Std"';
        ctx.fillText(`avg: ${frameTiming.fpsAvg.toFixed(1)} min: ${frameTiming.fpsMin.toFixed(1)}`, 5, 5);
    }
}
