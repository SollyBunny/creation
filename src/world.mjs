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
        this.active = [];
    }

    index(x, y) {
        return y * this.width + x;
    }

    get(x, y) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
        return this.data[this.index(x, y)];
    }

    /** Physics lookup with both coordinates wrapping around the looping world.
     * Terrain at the bottom edge becomes the roof above the top edge. */
    getWrapped(x, y) {
        const w = ((x % this.width) + this.width) % this.width;
        const h = ((y % this.height) + this.height) % this.height;
        return this.data[this.index(w, h)];
    }

    place(x, y, block) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
        this.data[this.index(x, y)] = block;
    }
}

function hash(x, y) {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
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
            world.data[world.index(x, y)] = block;
        }
    }

    // Scatter random blocks through the air so the materials show up above ground.
    const materials = Object.values(Blocks);
    for (let y = 0; y < ground; y++) {
        for (let x = 0; x < width; x++) {
            const i = world.index(x, y);
            if (world.data[i] === 0 && Math.random() < 0.01) {
                world.data[i] = materials[Math.floor(Math.random() * materials.length)];
            }
        }
    }
    return world;
}
