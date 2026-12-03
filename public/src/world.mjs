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

/** Fresh byte for a newly created tile. Tendency starts at LEFT (the backing
 * field's default); plasma starts out permanently supported. */
function tileByte(type, _x = 0, _y = 0) {
    const byte = type & TYPE_MASK;
    return matterOf(type) === Matter.ANCHOR ? byte | FLAG_SECURE : byte;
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
        // Vacancies created by user edits between steps (removeTile/setTile
        // bookkeeping in the original map).
        this.pendingVacated = [];
        // Scratch for the security flood (§!1§ appends to the work vector).
        this.work = [];
        this.queued = new Uint8Array(width * height);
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
        const i = this.index(x, y);
        const old = this.data[i];
        this.data[i] = tileByte(block, x, y);
        // The original's setTile(null) records the cell as vacated, and
        // addTile() starts a cascade when an insecure tile is placed. Queue
        // the cell so the next step can unsecure neighbours and let liquids
        // flow into it — otherwise secure water stays contained by a hole.
        if (old & TYPE_MASK) this.pendingVacated.push(i);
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
        // Pick up cells emptied (or refilled) by edits since the last step.
        for (let k = 0; k < this.pendingVacated.length; k++) {
            this.vacated.push(this.pendingVacated[k]);
        }
        this.pendingVacated.length = 0;

        // §return§ scans x-major, top to bottom inside each column. That
        // order matters: diagonal/vertical interactions are order-dependent.
        const active = this.active;
        active.length = 0;
        for (let x = 0; x < this.width; x++) {
            for (let y = 0; y < this.height; y++) {
                const i = this.index(x, y);
                // §return§ gathers only insecure tiles; secure ones are
                // excluded from reactions, security and movement.
                if ((data[i] & TYPE_MASK) && !(data[i] & FLAG_SECURE)) active.push(i);
            }
        }

        // §]3§: reactions, §!1§ security flood, §-$§ movement, vacancy cascade.
        for (let k = 0; k < active.length; k++) this.react(active[k]);
        this.securityFlood(active);
        // §-$§ takes a length snapshot; tiles appended during the flood are
        // included, but the move pass never appends more.
        const count = active.length;
        for (let k = 0; k < count; k++) this.moveAt(active[k]);
        this.processVacated();
    }

    /** §]3§.§!1§ / native: a full transitive flood. considerSecurity() runs
     * on every insecure tile; a tile that becomes secure (and is not liquid)
     * appends its insecure non-liquid neighbours to the work vector, which
     * is iterated with a dynamic length in the very same call. */
    securityFlood(active) {
        const work = this.work;
        const queued = this.queued;
        work.length = 0;
        queued.fill(0);
        for (let k = 0; k < active.length; k++) {
            work.push(active[k]);
            queued[active[k]] = 1;
        }
        for (let i = 0; i < work.length; i++) {
            const idx = work[i];
            const b = this.data[idx];
            if (!b || (b & FLAG_SECURE)) continue;
            this.considerSecurity(idx);
            const nb = this.data[idx];
            if (!(nb & FLAG_SECURE) || matterOf(typeOf(nb)) === Matter.LIQUID) continue;
            const x = idx % this.width, y = (idx / this.width) | 0;
            this.native(work, queued, x, y - 1);
            this.native(work, queued, x, y + 1);
            this.native(work, queued, x - 1, y);
            this.native(work, queued, x + 1, y);
        }
    }

    /** §]3§.native: append an insecure non-liquid neighbour once. */
    native(work, queued, x, y) {
        const i = this.index(this.wrapX(x), this.wrapY(y));
        const b = this.data[i];
        if (!b || (b & FLAG_SECURE) || queued[i]) return;
        if (matterOf(typeOf(b)) === Matter.LIQUID) return;
        work.push(i);
        queued[i] = 1;
    }

    /** §do§ / §[C§ / §]!§ considerSecurity implementations. */
    considerSecurity(i) {
        const b = this.data[i];
        if (!(b & TYPE_MASK)) return;
        const matter = matterOf(typeOf(b));
        const x = i % this.width, y = (i / this.width) | 0;
        let secure = false;
        if (matter === Matter.STATIC) {
            // Supported by any secure static/anchor neighbour. The flood in
            // securityFlood propagates this transitively in one step.
            for (let d = 0; d < 4; d++) {
                const nb = this.byteWrapped(x + DX[d], y + DY[d]);
                if (!(nb & FLAG_SECURE)) continue;
                const nm = matterOf(typeOf(nb));
                if (nm === Matter.STATIC || nm === Matter.ANCHOR) {
                    secure = true;
                    break;
                }
            }
        } else if (matter === Matter.LIQUID) {
            // §[C§: rests when the cell below is secure and both horizontal
            // neighbours are occupied.
            const below = this.byteWrapped(x, y + 1);
            secure = !!(below & FLAG_SECURE) &&
                !!(this.byteWrapped(x - 1, y) & TYPE_MASK) &&
                !!(this.byteWrapped(x + 1, y) & TYPE_MASK);
        } else if (matter === Matter.RISING) {
            // §]!: a non-air, non-steel/water tile directly above makes the
            // tile secure, and that branch deletes it. Air or a conductor
            // above leaves it insecure and alive.
            const above = typeOf(this.byteWrapped(x, y - 1));
            if (above !== 0 && above !== Blocks.STEEL && above !== Blocks.WATER) {
                this.clearCell(x, y);
                return;
            }
            secure = false;
        }
        this.data[i] = secure ? b | FLAG_SECURE : b & ~FLAG_SECURE;
    }

    /** Reactions from §9E§/§0@§ (water) and §&5§ (lava). Electricity's
     * removal happens in considerSecurity (it is deleted when secure). */
    react(i) {
        const b = this.data[i];
        if (!(b & TYPE_MASK)) return;
        const type = typeOf(b);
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
                    // Raw bytecode recovers the label FFDec lost: the lava
                    // cell turns to rock and the water tile is removed.
                    this.setByteWrapped(nx, ny, tileByte(Blocks.ROCK, nx, ny));
                    this.clearCell(x, y);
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
    moveAt(i, depth = 0, force = false) {
        const b = this.data[i];
        if (!(b & TYPE_MASK) || ((b & FLAG_MOVED) && !force) || (b & FLAG_SECURE)) return false;
        const x = i % this.width, y = (i / this.width) | 0;
        const matter = matterOf(typeOf(b));
        let moved = false;

        if (matter === Matter.STATIC) {
            // Base tile class §63§: unsupported solids fall straight down.
            moved = this.tryMove(x, y, x, y + 1, depth, force);
        } else if (matter === Matter.LIQUID) {
            const side = tendencyOf(b) === TENDENCY_LEFT ? -1 : 1;
            // §[C§: when the cell below is liquid and the path is clear, the
            // liquid escapes diagonally first; otherwise it falls straight
            // down, then steps sideways and retries the drop below.
            const below = typeOf(this.byteWrapped(x, y + 1));
            if (matterOf(below) === Matter.LIQUID &&
                ((this.byteWrapped(x, y + 2) & TYPE_MASK) ||
                    (this.byteWrapped(x - side, y) & TYPE_MASK))) {
                moved = this.tryMove(x, y, x + side, y + 1, depth, force);
            }
            if (!moved) moved = this.tryMove(x, y, x, y + 1, depth, force);
            if (!moved) {
                const sx = x + side;
                if (this.tryMove(x, y, sx, y, depth, force)) {
                    moved = true;
                    this.tryMove(sx, y, sx, y + 1, depth, force);
                } else {
                    // §63§.§?8§ flips the alternating tendency when blocked.
                    this.data[i] = flipTendency(this.data[i]);
                }
            }
        } else if (matter === Matter.RISING) {
            // §]!.move(): four conductor-gated phases, then a final climb.
            // C is §!F§ — only steel/water count as conductors.
            const D = tendencyOf(b) === TENDENCY_RIGHT ? -1 : 1;
            const C = (cx, cy) => {
                const t = typeOf(this.byteWrapped(cx, cy));
                return t === Blocks.STEEL || t === Blocks.WATER;
            };
            let R = false;
            let found = false;

            if (C(x + D, y)) {
                found = true;
                R = C(x + D, y - 1)
                    ? this.tryMove(x, y, x, y - 1, depth, force)
                    : this.tryMove(x, y, x + D, y - 1, depth, force);
            }
            if (!R && C(x, y + D)) {
                found = true;
                R = C(x + 1, y + D)
                    ? this.tryMove(x, y, x + 1, y, depth, force)
                    : this.tryMove(x, y, x + 1, y + D, depth, force);
            }
            if (!R && C(x - D, y)) {
                found = true;
                R = C(x - D, y + 1)
                    ? this.tryMove(x, y, x, y + 1, depth, force)
                    : this.tryMove(x, y, x - D, y + 1, depth, force);
            }
            if (!R && C(x, y - D)) {
                found = true;
                R = C(x - 1, y - D)
                    ? this.tryMove(x, y, x - 1, y, depth, force)
                    : this.tryMove(x, y, x - 1, y - D, depth, force);
            }
            if (!R && !found) R = this.tryMove(x, y, x, y - 1, depth, force);
            if (!R) this.data[i] = flipTendency(this.data[i]);
            moved = R;
        }
        return moved;
    }

    /** §]3§.moveTile. An occupied destination is displaced by recursively
     * calling the occupant's move() first; only liquids have a depth cap.
     * `force` mirrors the original's stepNum stamp on the displaced tile. */
    tryMove(fx, fy, tx, ty, depth = 0, force = false) {
        const sx = this.wrapX(fx), sy = this.wrapY(fy);
        const src = this.index(sx, sy);
        const b = this.data[src];
        if (!(b & TYPE_MASK) || ((b & FLAG_MOVED) && !force)) return false;

        const dx = this.wrapX(tx), dy = this.wrapY(ty);
        const dst = this.index(dx, dy);
        const occupant = this.data[dst];
        if (occupant & TYPE_MASK) {
            const moverMatter = matterOf(typeOf(b));
            if ((moverMatter === Matter.LIQUID && depth >= 5) ||
                (occupant & (FLAG_SECURE | FLAG_MOVED))) {
                return false;
            }
            // Stamp the occupant before recursion, exactly like the original
            // sets dest.stepNum = current; this stops cycles and double moves.
            this.data[dst] = occupant | FLAG_MOVED;
            if (!this.moveAt(dst, depth + 1, true)) return false;
        }

        this.data[dst] = b | FLAG_MOVED;
        this.clearCell(fx, fy);
        return true;
    }

    /** §]3§.processVacatedTiles / §<<§ / §-E§. Only secure neighbours are
     * considered. A static neighbour whose support pointed at the hole is
     * merely unsecured (it falls on a later step); a liquid neighbour other
     * than the cell below the hole moves into the hole immediately. */
    processVacated() {
        // [offset to neighbour, direction from that neighbour to the hole]
        const checks = [
            [0, -1, DIR_DOWN],
            [0, 1, DIR_UP],
            [-1, 0, DIR_RIGHT],
            [1, 0, DIR_LEFT],
        ];
        for (let k = 0; k < this.vacated.length; k++) {
            const hole = this.vacated[k];
            if (this.data[hole] & TYPE_MASK) continue;
            const x = hole % this.width, y = (hole / this.width) | 0;
            for (let d = 0; d < checks.length; d++) {
                const [ox, oy, dir] = checks[d];
                const nx = this.wrapX(x + ox), ny = this.wrapY(y + oy);
                const ni = this.index(nx, ny);
                const b = this.data[ni];
                // §-E§ skips null and already-insecure neighbours.
                if (!(b & FLAG_SECURE)) continue;
                const matter = matterOf(typeOf(b));
                if (matter === Matter.STATIC && matter !== Matter.ANCHOR) {
                    // §50§ (support direction) is not stored in the byte;
                    // approximate it by checking for another secure static
                    // neighbour. Without one, unsecure this tile so that it
                    // falls on the next step.
                    let other = false;
                    for (let d2 = 0; d2 < 4; d2++) {
                        const ax = this.wrapX(nx + DX[d2]);
                        const ay = this.wrapY(ny + DY[d2]);
                        if (ax === x && ay === y) continue;
                        const nb = this.byteWrapped(ax, ay);
                        if (!(nb & FLAG_SECURE)) continue;
                        const nm = matterOf(typeOf(nb));
                        if (nm === Matter.STATIC || nm === Matter.ANCHOR) {
                            other = true;
                            break;
                        }
                    }
                    if (!other) {
                        this.data[ni] = b & ~FLAG_SECURE;
                        this.vacated.push(ni);
                    }
                } else if (matter === Matter.LIQUID && dir !== DIR_UP) {
                    this.data[ni] = b & ~FLAG_SECURE;
                    const tendency = nx < x ? TENDENCY_LEFT
                        : nx > x ? TENDENCY_RIGHT : tendencyOf(b);
                    this.data[ni] = withTendency(this.data[ni], tendency);
                    if (this.tryMove(nx, ny, x, y, 0)) break;
                }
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
