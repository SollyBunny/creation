export const BLOCK_SIZE = 10;

export const Blocks = {
    PLASMA: 1,
    DIRT: 2,
    STEEL: 3,
    WATER: 4,
    LAVA: 5,
    GRASS: 6,
    ROCK: 7,
    ELECTRICITY: 8,
}

/** A tile is one byte. The low nibble is the material id; the high nibble
 * holds the simulation state that used to live on the original tile objects.
 *
 *   bits 0-3  material id (Blocks, 0 = air)
 *   bit  4    tendency: 0 = left, 1 = right (liquids / rising tiles)
 *   bit  5    moved: already processed this step (replaces the original
 *             per-tile `stepNum` comparison)
 *   bit  6    secure: supported, so it must not fall this step
 *   bit  7    unused
 */
export const TYPE_MASK = 0x0f;
export const FLAG_TENDENCY = 0x10;
export const FLAG_MOVED = 0x20;
export const FLAG_SECURE = 0x40;
export const FLAGS_MASK = FLAG_TENDENCY | FLAG_MOVED | FLAG_SECURE;

/** Classify a material the way the original tile classes do. */
export const Matter = {
    AIR: 0,
    ANCHOR: 1,   // plasma: always secure, never moves
    STATIC: 2,   // dirt, steel, grass, rock: fall when unsupported
    LIQUID: 3,   // water, lava: flow down / diagonally / sideways
    RISING: 4,   // electricity: travels upward
};

const MATTER_OF = {
    [Blocks.PLASMA]: Matter.ANCHOR,
    [Blocks.DIRT]: Matter.STATIC,
    [Blocks.STEEL]: Matter.STATIC,
    [Blocks.GRASS]: Matter.STATIC,
    [Blocks.ROCK]: Matter.STATIC,
    [Blocks.WATER]: Matter.LIQUID,
    [Blocks.LAVA]: Matter.LIQUID,
    [Blocks.ELECTRICITY]: Matter.RISING,
};

/** Matter class of a material id (not of a packed byte). */
export function matterOf(type) {
    return MATTER_OF[type] ?? Matter.AIR;
}

export function typeOf(byte) {
    return byte & TYPE_MASK;
}

// Directions as numbered by the original tile class (§9E§/§63§).
const DIR_LEFT = 0;
const DIR_RIGHT = 1;
const DIR_UP = 2;
const DIR_DOWN = 3;
const DX = [-1, 1, 0, 0];
const DY = [0, 0, -1, 1];

const TENDENCY_LEFT = 0;
const TENDENCY_RIGHT = 1;

function tendencyOf(byte) {
    return byte & FLAG_TENDENCY ? TENDENCY_RIGHT : TENDENCY_LEFT;
}

function withTendency(byte, tendency) {
    return tendency === TENDENCY_RIGHT
        ? byte | FLAG_TENDENCY
        : byte & ~FLAG_TENDENCY;
}

function flipTendency(byte) {
    return byte ^ FLAG_TENDENCY;
}

/** Fresh byte for a newly created tile. The original derives the initial
 * left/right tendency from (x + y) parity; plasma starts out supported. */
function tileByte(type, x, y) {
    let byte = type & TYPE_MASK;
    if ((x + y) & 1) byte |= FLAG_TENDENCY;
    if (matterOf(type) === Matter.ANCHOR) byte |= FLAG_SECURE;
    return byte;
}

/** How each block interacts with the player's body. */
export const Collision = {
    NONE: 0,      // pass straight through
    SOLID: 1,     // blocks movement from every direction
    PLATFORM: 2,  // pass through, but can be stood on from above
    FLUID: 3,     // pass through, but slow falling
};

const BLOCK_COLLISION = {
    [Blocks.PLASMA]: Collision.SOLID,
    [Blocks.DIRT]: Collision.SOLID,
    [Blocks.STEEL]: Collision.PLATFORM,
    [Blocks.WATER]: Collision.FLUID,
    [Blocks.LAVA]: Collision.FLUID,
    [Blocks.GRASS]: Collision.SOLID,
    [Blocks.ROCK]: Collision.SOLID,
    [Blocks.ELECTRICITY]: Collision.NONE,
};

/** Air (0) and electricity have no collision at all. */
export function collisionOf(block) {
    return BLOCK_COLLISION[block] ?? Collision.NONE;
}

export class World {
    constructor(width, height) {
        this.width = width;
        this.height = height;
        this.data = new Uint8Array(this.width * this.height);
        // Scratch state for one simulation step. Persistent tile state lives
        // entirely in `data`; these arrays are rebuilt each step.
        this.active = [];
        this.vacated = [];
        // Used for the one-hop support relaxation (see markSupport).
        this.supportSet = [];
        this.supportClear = [];
    }

    index(x, y) {
        return y * this.width + x;
    }

    wrapX(x) {
        return ((x % this.width) + this.width) % this.width;
    }

    wrapY(y) {
        return ((y % this.height) + this.height) % this.height;
    }

    /** Raw packed tile byte, without wrapping. */
    byte(x, y) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
        return this.data[this.index(x, y)];
    }

    /** Raw packed tile byte with both coordinates wrapping. */
    byteWrapped(x, y) {
        return this.data[this.index(this.wrapX(x), this.wrapY(y))];
    }

    setByteWrapped(x, y, byte) {
        const i = this.index(this.wrapX(x), this.wrapY(y));
        // A cell that becomes empty can be filled by the cascade later in the
        // step (§]3§.setTile records it in the vacated-points vector).
        if (byte === 0 && this.data[i]) this.vacated.push(i);
        this.data[i] = byte;
    }

    clearCell(x, y) {
        this.setByteWrapped(x, y, 0);
    }

    /** Material id only — the renderer and player do not see simulation flags. */
    get(x, y) {
        return typeOf(this.byte(x, y));
    }

    /** Physics lookup with both coordinates wrapping around the looping world.
     * Terrain at the bottom edge becomes the roof above the top edge. */
    getWrapped(x, y) {
        return typeOf(this.byteWrapped(x, y));
    }

    place(x, y, block) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
        this.data[this.index(x, y)] = tileByte(block, x, y);
    }

    // ------------------------------------------------------------------
    // Tile simulation. This is a port of the decompiled dynamic map
    // (§^E§/§]3§.as) and its tile classes (§9E§/*.as). The originals stored
    // a full object per tile; here all of that state is packed into one byte.
    // ------------------------------------------------------------------

    /** One simulation tick: reactions, support, movement, vacated cascade. */
    step() {
        const data = this.data;
        // The original stamped each tile with a `stepNum` and skipped tiles
        // whose stamp already matched. A single "moved" bit cleared at the
        // start of every step does the same job. Secure survives between
        // steps (the original recomputes it in place), tendency persists too.
        for (let i = 0; i < data.length; i++) {
            const b = data[i];
            if (b & TYPE_MASK) data[i] = b & ~FLAG_MOVED;
        }
        this.vacated.length = 0;

        // §return§ scans x-major, top to bottom inside each column. That
        // order matters: diagonal/vertical interactions are order-dependent.
        const active = this.active;
        active.length = 0;
        for (let x = 0; x < this.width; x++) {
            for (let y = 0; y < this.height; y++) {
                const i = this.index(x, y);
                if (data[i] & TYPE_MASK) active.push(i);
            }
        }

        // §]3§.doChemicalReactions, then §!1§/§-$§, then processVacatedTiles.
        for (let k = 0; k < active.length; k++) this.react(active[k]);
        this.markSupport();
        for (let k = 0; k < active.length; k++) this.considerSecurity(active[k]);
        for (let k = 0; k < active.length; k++) this.moveAt(active[k]);
        this.processVacated();
    }

    /** Static support (§do§.considerSecurity). A solid is secure when one of
     * its four neighbours is already a secure static tile or a plasma anchor.
     * The original tracks a §#3§ hop distance to the anchor and only advances
     * one hop per step, so support relaxes outward gradually rather than
     * flooding the whole world at once. */
    markSupport() {
        const data = this.data;
        const w = this.width, h = this.height;
        const set = this.supportSet;
        const clear = this.supportClear;
        set.length = 0;
        clear.length = 0;
        for (let x = 0; x < w; x++) {
            for (let y = 0; y < h; y++) {
                const i = this.index(x, y);
                const b = data[i];
                if (!b || matterOf(typeOf(b)) !== Matter.STATIC) continue;
                let supported = false;
                for (let d = 0; d < 4; d++) {
                    const nb = this.byteWrapped(x + DX[d], y + DY[d]);
                    if (!(nb & FLAG_SECURE)) continue;
                    const matter = matterOf(typeOf(nb));
                    if (matter === Matter.ANCHOR || matter === Matter.STATIC) {
                        supported = true;
                        break;
                    }
                }
                if (supported && !(b & FLAG_SECURE)) set.push(i);
                else if (!supported && (b & FLAG_SECURE)) clear.push(i);
            }
        }
        for (let k = 0; k < set.length; k++) data[set[k]] |= FLAG_SECURE;
        for (let k = 0; k < clear.length; k++) data[clear[k]] &= ~FLAG_SECURE;
    }

    /** §[C§.considerSecurity / §]!§.considerSecurity. Unlike a flood fill
     * this recomputes each tile's flag in place, keeping the previous value
     * available to the reaction pass at the start of the next step. */
    considerSecurity(i) {
        const b = this.data[i];
        if (!(b & TYPE_MASK)) return;
        const matter = matterOf(typeOf(b));
        if (matter !== Matter.LIQUID && matter !== Matter.RISING) return;
        const x = i % this.width, y = (i / this.width) | 0;
        let secure = false;
        if (matter === Matter.LIQUID) {
            // A liquid rests only when the cell below is secure and both
            // sides are occupied; otherwise it is free to flow.
            const below = this.byteWrapped(x, y + 1);
            secure = !!(below & FLAG_SECURE) &&
                !!(this.byteWrapped(x - 1, y) & TYPE_MASK) &&
                !!(this.byteWrapped(x + 1, y) & TYPE_MASK);
        } else {
            // Electricity is secure only while a conductor sits above it.
            const above = typeOf(this.byteWrapped(x, y - 1));
            secure = above === Blocks.STEEL || above === Blocks.WATER;
        }
        this.data[i] = secure ? b | FLAG_SECURE : b & ~FLAG_SECURE;
    }

    /** Reactions from §9E§/§0@§ (water), §&5§ (lava) and §]!§ (electricity). */
    react(i) {
        const b = this.data[i];
        if (!(b & TYPE_MASK)) return;
        const type = typeOf(b);

        if (type === Blocks.ELECTRICITY && !(b & FLAG_SECURE)) {
            // Unsupported electricity vanishes (§]!§.doChemicalReactions).
            this.clearCell(i % this.width, (i / this.width) | 0);
            return;
        }
        if (type !== Blocks.WATER && type !== Blocks.LAVA) return;

        const x = i % this.width, y = (i / this.width) | 0;
        // The original calls doReaction for all four neighbours (§[C§.324-355).
        for (let d = 0; d < 4; d++) {
            // A conversion may have changed this tile already (water -> grass,
            // lava -> rock); those new materials have no further reactions.
            const current = typeOf(this.data[i]);
            if (current !== Blocks.WATER && current !== Blocks.LAVA) break;
            const nx = this.wrapX(x + DX[d]);
            const ny = this.wrapY(y + DY[d]);
            const nt = typeOf(this.byteWrapped(nx, ny));
            if (!nt) continue;
            if (current === Blocks.WATER) {
                if (d === DIR_DOWN && nt === Blocks.DIRT) {
                    // Water resting on dirt becomes grass (§0@§, DIR_DOWN).
                    this.setByteWrapped(x, y, tileByte(Blocks.GRASS, x, y));
                } else if (nt === Blocks.LAVA) {
                    // The decompiled water/lava branch is truncated; mirror
                    // lava's rule: lava is quenched to rock.
                    this.setByteWrapped(nx, ny, 0);
                    this.setByteWrapped(x, y, tileByte(Blocks.ROCK, x, y));
                }
            } else {
                if (nt === Blocks.GRASS) {
                    // Lava burns grass away (§&5§).
                    this.setByteWrapped(nx, ny, 0);
                } else if (nt === Blocks.DIRT) {
                    this.setByteWrapped(nx, ny, tileByte(Blocks.LAVA, nx, ny));
                } else if (nt === Blocks.WATER) {
                    this.setByteWrapped(nx, ny, 0);
                    this.setByteWrapped(x, y, tileByte(Blocks.ROCK, x, y));
                }
            }
        }
    }

    /** §-$§: one tile's move(). `depth` is the recursive-displacement depth. */
    moveAt(i, depth = 0) {
        const b = this.data[i];
        if (!(b & TYPE_MASK) || (b & FLAG_MOVED) || (b & FLAG_SECURE)) return false;
        const x = i % this.width, y = (i / this.width) | 0;
        const matter = matterOf(typeOf(b));
        let moved = false;

        if (matter === Matter.STATIC) {
            // Base tile class §63§: unsupported solids fall straight down.
            moved = this.tryMove(x, y, x, y + 1, depth);
        } else if (matter === Matter.LIQUID) {
            const side = tendencyOf(b) === TENDENCY_LEFT ? -1 : 1;
            // §[C§: when the cell below is liquid and the path is clear, the
            // liquid escapes diagonally first; otherwise it falls straight
            // down, then steps sideways and retries the drop below.
            const below = typeOf(this.byteWrapped(x, y + 1));
            if (matterOf(below) === Matter.LIQUID &&
                !(this.byteWrapped(x - side, y) & TYPE_MASK) &&
                !(this.byteWrapped(x, y + 2) & TYPE_MASK)) {
                moved = this.tryMove(x, y, x + side, y + 1, depth);
            }
            if (!moved) moved = this.tryMove(x, y, x, y + 1, depth);
            if (!moved) {
                const sx = x + side;
                if (this.tryMove(x, y, sx, y, depth)) {
                    moved = true;
                    this.tryMove(sx, y, sx, y + 1, depth);
                } else {
                    // §63§.§?8§ flips the alternating tendency when blocked.
                    this.data[i] = flipTendency(this.data[i]);
                }
            }
        } else if (matter === Matter.RISING) {
            // §]!§: electricity climbs, favouring its current side first.
            const side = tendencyOf(b) === TENDENCY_RIGHT ? -1 : 1;
            moved = this.tryMove(x, y, x + side, y, depth) ||
                this.tryMove(x, y, x, y - 1, depth) ||
                this.tryMove(x, y, x + side, y - 1, depth);
            if (!moved) this.data[i] = flipTendency(this.data[i]);
        }
        return moved;
    }

    /** §]3§.moveTile. Liquids push an unsecured occupant out of the way
     * first (recursively, at most five levels deep), then retry the move. */
    tryMove(fx, fy, tx, ty, depth = 0) {
        const sx = this.wrapX(fx), sy = this.wrapY(fy);
        const src = this.index(sx, sy);
        const b = this.data[src];
        if (!(b & TYPE_MASK) || (b & FLAG_MOVED)) return false;

        const dx = this.wrapX(tx), dy = this.wrapY(ty);
        const dst = this.index(dx, dy);
        const occupant = this.data[dst];
        if (occupant & TYPE_MASK) {
            if (depth >= 5 || matterOf(typeOf(b)) !== Matter.LIQUID ||
                (occupant & (FLAG_SECURE | FLAG_MOVED))) {
                return false;
            }
            if (!this.moveAt(dst, depth + 1)) return false;
        }

        // The destination gets the moved bit so it cannot move again this
        // step; the vacated source is recorded for the cascade.
        this.data[dst] = b | FLAG_MOVED;
        this.clearCell(fx, fy);
        return true;
    }

    /** §]3§.processVacatedTiles / §<<§ / §-E§: when a cell empties, a nearby
     * unsupported tile (or liquid) can immediately slide into it. */
    processVacated() {
        const order = [DIR_UP, DIR_DOWN, DIR_LEFT, DIR_RIGHT];
        for (let k = 0; k < this.vacated.length; k++) {
            const hole = this.vacated[k];
            if (this.data[hole] & TYPE_MASK) continue;
            const x = hole % this.width, y = (hole / this.width) | 0;
            for (let d = 0; d < order.length; d++) {
                const dir = order[d];
                const nx = this.wrapX(x + DX[dir]);
                const ny = this.wrapY(y + DY[dir]);
                const ni = this.index(nx, ny);
                let b = this.data[ni];
                const t = typeOf(b);
                if (!t || (b & FLAG_MOVED)) continue;
                const matter = matterOf(t);
                if (matter === Matter.ANCHOR || matter === Matter.RISING) continue;
                if (matter === Matter.STATIC && (b & FLAG_SECURE)) {
                    // §-E§: a supported neighbour loses its support when the
                    // adjacent cell empties; it falls on a later pass/step.
                    this.data[ni] = b & ~FLAG_SECURE;
                    continue;
                }
                if (matter === Matter.LIQUID) b &= ~FLAG_SECURE;
                const tendency = nx < x ? TENDENCY_LEFT
                    : nx > x ? TENDENCY_RIGHT : tendencyOf(b);
                this.data[ni] = withTendency(b, tendency);
                if (this.tryMove(nx, ny, x, y)) break;
            }
        }
    }
}

function hash(x, y) {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The starting scene: empty space with one plasma platform, eight blocks
 * wide and one block thick, directly under the player's spawn. Plasma is the
 * original's anchor material, so the platform is stable under the tile sim. */
export function makeInitialWorld(width, height, spawnX = 0, spawnY = 16) {
    const world = new World(width, height);
    const platformY = spawnY + 1;
    for (let x = spawnX - 4; x < spawnX + 4; x++) {
        world.place(world.wrapX(x), platformY, Blocks.PLASMA);
    }
    return world;
}

/** A simple generated terrain, with ground aligned to `groundRow`. */
export function makeWorld(width, height, groundRow = Math.floor(height / 2)) {
    const world = new World(width, height);
    const ores = [Blocks.STEEL, Blocks.WATER, Blocks.LAVA, Blocks.ELECTRICITY, Blocks.PLASMA];
    const ground = Math.max(0, Math.min(height - 1, groundRow));

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const n = hash(x, y);
            let block = 0;
            if (y === ground) {
                block = n < 0.12 ? Blocks.DIRT : Blocks.GRASS;
            } else if (y > ground) {
                const depth = y - ground;
                if (depth < 3) {
                    block = Blocks.DIRT;
                } else {
                    block = Blocks.ROCK;
                    if (n < 0.035) {
                        block = ores[Math.floor(hash(x + 17, y + 31) * ores.length)];
                    }
                }
            }
            world.data[world.index(x, y)] = tileByte(block, x, y);
        }
    }

    // Scatter random blocks through the air so the materials show up above ground.
    const materials = Object.values(Blocks);
    for (let y = 0; y < ground; y++) {
        for (let x = 0; x < width; x++) {
            const i = world.index(x, y);
            if (world.data[i] === 0 && Math.random() < 0.01) {
                world.data[i] = tileByte(
                    materials[Math.floor(Math.random() * materials.length)], x, y);
            }
        }
    }

    // The original levels are anchored by plasma. A bedrock row at the bottom
    // keeps the generated terrain from collapsing when the sim starts; the
    // world wraps vertically, so this row is also the roof above y = 0.
    for (let x = 0; x < width; x++) {
        world.data[world.index(x, height - 1)] = tileByte(Blocks.PLASMA, x, height - 1);
    }
    return world;
}
