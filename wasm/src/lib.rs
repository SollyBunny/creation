use wasm_bindgen::prelude::*;
use js_sys::Uint8Array;

#[wasm_bindgen]
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Block {
    AIR = 0,
    PLASMA = 1,
    DIRT = 2,
    STEEL = 3,
    WATER = 4,
    LAVA = 5,
    GRASS = 6,
    ROCK = 7,
    ELECTRICITY = 8,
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
const BLOCK_MASK: u8 = 0x0f;
const FLAG_TENDENCY: u8 = 0x10;
const FLAG_MOVED: u8 = 0x20;
const FLAG_SECURE: u8 = 0x40;

/// Classify a material the way the original tile classes do.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Matter {
    AIR,
    ANCHOR, // plasma: always secure, never moves
    STATIC, // dirt, steel, grass, rock: fall when unsupported
    LIQUID, // water, lava: flow down / diagonally / sideways
    RISING, // electricity: travels upward
}

fn matter_of(block: u8) -> Matter {
    match block & BLOCK_MASK {
        0 => Matter::AIR,
        1 => Matter::ANCHOR,
        2 | 3 | 6 | 7 => Matter::STATIC,
        4 | 5 => Matter::LIQUID,
        8 => Matter::RISING,
        _ => Matter::AIR,
    }
}

fn block_of(byte: u8) -> u8 {
    byte & BLOCK_MASK
}

// Directions as numbered by the original tile class (§9E§/§63§).
const DIR_LEFT: usize = 0;
const DIR_RIGHT: usize = 1;
const DIR_UP: usize = 2;
const DIR_DOWN: usize = 3;

const DX: [i32; 4] = [-1, 1, 0, 0];
const DY: [i32; 4] = [0, 0, -1, 1];

const TENDENCY_LEFT: u8 = 0;
const TENDENCY_RIGHT: u8 = 1;

fn tendency_of(byte: u8) -> u8 {
    if byte & FLAG_TENDENCY != 0 {
        TENDENCY_RIGHT
    } else {
        TENDENCY_LEFT
    }
}

fn with_tendency(byte: u8, tendency: u8) -> u8 {
    if tendency == TENDENCY_RIGHT {
        byte | FLAG_TENDENCY
    } else {
        byte & !FLAG_TENDENCY
    }
}

fn flip_tendency(byte: u8) -> u8 {
    byte ^ FLAG_TENDENCY
}

/** Fresh byte for a newly created tile. Tendency starts at LEFT (the backing
 * field's default); plasma starts out permanently supported. */
fn tile_byte(block: Block, _x: i32, _y: i32) -> u8 {
    let b = block as u8;

    if matter_of(b) == Matter::ANCHOR {
        b | FLAG_SECURE
    } else {
        b
    }
}

fn wrap(value: i32, size: usize) -> usize {
    value.rem_euclid(size as i32) as usize
}

/// Allocate a buffer for JavaScript to initialize and transfer to World.
///
/// The returned pointer owns a zero-initialized allocation of exactly `len`
/// bytes. Pass it to World::new to transfer ownership.
#[wasm_bindgen]
pub fn alloc_data(len: usize) -> u32 {
    let data = vec![0u8; len].into_boxed_slice();
    Box::into_raw(data) as *mut u8 as u32
}

#[wasm_bindgen]
pub struct World {
    width: usize,
    height: usize,
    data: Vec<u8>,
    queued: Vec<u8>,

    // Scratch state for one simulation step. Persistent tile state lives
    // entirely in `data`; these arrays are rebuilt each step.
    work: Vec<usize>,
    active: Vec<usize>,
    vacated: Vec<usize>,

    // Vacancies created by user edits between steps (removeTile/setTile
    // bookkeeping in the original map).
    pending_vacated: Vec<usize>,
}

#[wasm_bindgen]
impl World {
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        data: Option<Uint8Array>,
    ) -> Result<World, JsValue> {
        let width = width as usize;
        let height = height as usize;

        if width == 0 || height == 0 {
            return Err(JsValue::from_str("World dimensions must be non-zero"));
        }

        let len = width
            .checked_mul(height)
            .ok_or_else(|| JsValue::from_str("World dimensions overflow"))?;

        if data.as_ref().is_some_and(|data| data.length() as usize != len) {
            return Err(JsValue::from_str("Input data doesn't match dimensions"));
        }

        let make_platform = data.is_none();

        let data = match data {
            Some(data) => data.to_vec(),
            None => vec![0; len],
        };
        let mut world = World {
            width,
            height,
            data,
            queued: vec![0; len],
            work: Vec::new(),
            active: Vec::new(),
            vacated: Vec::new(),
            pending_vacated: Vec::new(),
        };

        if make_platform {
            for x in -4..4 {
                world.set_byte_wrapped(x, 10, tile_byte(Block::PLASMA, x, 10));
            }
        }

        Ok(world)
    }

    #[wasm_bindgen(getter)]
    pub fn data(&self) -> Uint8Array {
        unsafe {
            Uint8Array::view(&self.data)
        }
    }

    /// Width of the world.
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.width as u32
    }

    /// Height of the world.
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.height as u32
    }

    /// Place a block at the given coordinates.
    pub fn place(&mut self, x: i32, y: i32, block: Block) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }

        let i = self.index(x, y);
        let old = self.data[i];

        self.data[i] = tile_byte(block, x, y);

        // The original's setTile(null) records the cell as vacated, and
        // addTile() starts a cascade when an insecure tile is placed. Queue
        // the cell so the next step can unsecure neighbours and let liquids
        // flow into it — otherwise secure water stays contained by a hole.
        if block_of(old) != Block::AIR as u8 {
            self.pending_vacated.push(i);
        }
    }

    /** Material id only — the renderer and player do not see simulation flags. */
    pub fn get(&self, x: i32, y: i32) -> u8 {
        block_of(self.byte(x, y))
    }

    /** Physics lookup with both coordinates wrapping around the looping world.
     * Terrain at the bottom edge becomes the roof above the top edge. */
    #[wasm_bindgen(js_name = getWrapped)]
    pub fn get_wrapped(&self, x: i32, y: i32) -> u8 {
        block_of(self.byte_wrapped(x, y))
    }

    /// One simulation tick: reactions, support, movement, vacated cascade.
    pub fn step(&mut self) {
        let len = self.data.len();

        // The original stamped each tile with a `stepNum` and skipped tiles
        // whose stamp already matched. A single "moved" bit cleared at the
        // start of every step does the same job. Secure survives between
        // steps (the original recomputes it in place), tendency persists too.
        for i in 0..len {
            let b = self.data[i];

            if block_of(b) != Block::AIR as u8 {
                self.data[i] = b & !FLAG_MOVED;
            }
        }

        self.vacated.clear();

        // Pick up cells emptied (or refilled) by edits since the last step.
        self.vacated.extend_from_slice(&self.pending_vacated);
        self.pending_vacated.clear();

        // §return§ scans x-major, top to bottom inside each column. That
        // order matters: diagonal/vertical interactions are order-dependent.
        self.active.clear();

        for x in 0..self.width {
            for y in 0..self.height {
                let i = self.index_usize(x, y);

                // §return§ gathers only insecure tiles; secure ones are
                // excluded from reactions, security and movement.
                if block_of(self.data[i]) != Block::AIR as u8
                    && self.data[i] & FLAG_SECURE == 0
                {
                    self.active.push(i);
                }
            }
        }

        // §]3§: reactions, §!1§ security flood, §-$§ movement, vacancy cascade.
        let active_len = self.active.len();

        for k in 0..active_len {
            let i = self.active[k];
            self.react(i);
        }

        self.security_flood();

        // §-$§ takes a length snapshot; tiles appended during the flood are
        // included, but the move pass never appends more.
        let active_len = self.active.len();

        for k in 0..active_len {
            let i = self.active[k];
            self.move_at(i, 0, false);
        }

        self.process_vacated();
    }
}

impl World {
    fn index(&self, x: i32, y: i32) -> usize {
        y as usize * self.width + x as usize
    }

    fn index_usize(&self, x: usize, y: usize) -> usize {
        y * self.width + x
    }

    fn wrap_x(&self, x: i32) -> usize {
        wrap(x, self.width)
    }

    fn wrap_y(&self, y: i32) -> usize {
        wrap(y, self.height)
    }

    /** Raw packed tile byte, without wrapping. */
    fn byte(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return 0;
        }

        self.data[self.index(x, y)]
    }

    /** Raw packed tile byte with both coordinates wrapping. */
    fn byte_wrapped(&self, x: i32, y: i32) -> u8 {
        self.data[self.index_usize(self.wrap_x(x), self.wrap_y(y))]
    }

    fn set_byte_wrapped(&mut self, x: i32, y: i32, byte: u8) {
        let i = self.index_usize(self.wrap_x(x), self.wrap_y(y));

        // A cell that becomes empty can be filled by the cascade later in the
        // step (§]3§.setTile records it in the vacated-points vector).
        if byte == 0 && self.data[i] != 0 {
            self.vacated.push(i);
        }

        self.data[i] = byte;
    }

    fn clear_cell(&mut self, x: i32, y: i32) {
        self.set_byte_wrapped(x, y, 0);
    }

    /** §]3§.§!1§ / native: a full transitive flood. considerSecurity() runs
     * on every insecure tile; a tile that becomes secure (and is not liquid)
     * appends its insecure non-liquid neighbours to the work vector, which
     * is iterated with a dynamic length in the very same call. */
    fn security_flood(&mut self) {
        self.work.clear();

        self.queued.fill(0);

        for k in 0..self.active.len() {
            let i = self.active[k];
            self.work.push(i);
            self.queued[i] = 1;
        }

        let mut i = 0;

        while i < self.work.len() {
            let idx = self.work[i];
            i += 1;

            let b = self.data[idx];

            if b == 0 || b & FLAG_SECURE != 0 {
                continue;
            }

            self.consider_security(idx);

            let nb = self.data[idx];

            if nb & FLAG_SECURE == 0
                || matter_of(block_of(nb)) == Matter::LIQUID
            {
                continue;
            }

            let x = (idx % self.width) as i32;
            let y = (idx / self.width) as i32;

            self.native(x, y - 1);
            self.native(x, y + 1);
            self.native(x - 1, y);
            self.native(x + 1, y);
        }
    }

    /** §]3§.native: append an insecure non-liquid neighbour once. */
    fn native(&mut self, x: i32, y: i32) {
        let i = self.index_usize(self.wrap_x(x), self.wrap_y(y));
        let b = self.data[i];

        if b == 0 || b & FLAG_SECURE != 0 || self.queued[i] != 0 {
            return;
        }

        if matter_of(block_of(b)) == Matter::LIQUID {
            return;
        }

        self.work.push(i);
        self.queued[i] = 1;
    }

    /** §do§ / §[C§ / §]!§ considerSecurity implementations. */
    fn consider_security(&mut self, i: usize) {
        let b = self.data[i];

        if block_of(b) == Block::AIR as u8 {
            return;
        }

        let matter = matter_of(block_of(b));

        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;

        let mut secure = false;

        if matter == Matter::STATIC {
            // Supported by any secure static/anchor neighbour. The flood in
            // securityFlood propagates this transitively in one step.
            for d in 0..4 {
                let nb = self.byte_wrapped(x + DX[d], y + DY[d]);

                if nb & FLAG_SECURE == 0 {
                    continue;
                }

                let nm = matter_of(block_of(nb));

                if nm == Matter::STATIC || nm == Matter::ANCHOR {
                    secure = true;
                    break;
                }
            }
        } else if matter == Matter::LIQUID {
            // §[C§: rests when the cell below is secure and both horizontal
            // neighbours are occupied.
            let below = self.byte_wrapped(x, y + 1);

            secure =
                below & FLAG_SECURE != 0
                && block_of(self.byte_wrapped(x - 1, y)) != Block::AIR as u8
                && block_of(self.byte_wrapped(x + 1, y)) != Block::AIR as u8;
        } else if matter == Matter::RISING {
            // §]!: a non-air, non-steel/water tile directly above makes the
            // tile secure, and that branch deletes it. Air or a conductor
            // above leaves it insecure and alive.
            let above = block_of(self.byte_wrapped(x, y - 1));

            if above != 0
                && above != Block::STEEL as u8
                && above != Block::WATER as u8
            {
                self.clear_cell(x, y);
                return;
            }

            secure = false;
        }

        self.data[i] = if secure {
            b | FLAG_SECURE
        } else {
            b & !FLAG_SECURE
        };
    }

    /** Reactions from §9E§/§0@§ (water) and §&5§ (lava). Electricity's
     * removal happens in considerSecurity (it is deleted when secure). */
    fn react(&mut self, i: usize) {
        let b = self.data[i];
        let block = block_of(b);

        if block != Block::WATER as u8 && block != Block::LAVA as u8 {
            return;
        }

        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;

        // The original calls doReaction for all four neighbours (§[C§.324-355).
        for d in 0..4 {
            // A conversion may have changed this tile already (water -> grass,
            // lava -> rock); those new materials have no further reactions.
            let current = block_of(self.data[i]);

            if current != Block::WATER as u8 && current != Block::LAVA as u8 {
                break;
            }

            let nx = self.wrap_x(x + DX[d]) as i32;
            let ny = self.wrap_y(y + DY[d]) as i32;

            let nt = block_of(self.byte_wrapped(nx, ny));

            if nt == Block::AIR as u8 {
                continue;
            }

            if current == Block::WATER as u8 {
                if d == DIR_DOWN && nt == Block::DIRT as u8 {
                    // Water resting on dirt becomes grass (§0@§, DIR_DOWN).
                    self.set_byte_wrapped(x, y, tile_byte(Block::GRASS, x, y));
                } else if nt == Block::LAVA as u8 {
                    // Raw bytecode recovers the label FFDec lost: the lava
                    // cell turns to rock and the water tile is removed.
                    self.set_byte_wrapped(
                        nx,
                        ny,
                        tile_byte(Block::ROCK, nx, ny),
                    );

                    self.clear_cell(x, y);
                }
            } else {
                if nt == Block::GRASS as u8 {
                    // Lava burns grass away (§&5§).
                    self.set_byte_wrapped(nx, ny, 0);
                } else if nt == Block::DIRT as u8 {
                    self.set_byte_wrapped(
                        nx,
                        ny,
                        tile_byte(Block::LAVA, nx, ny),
                    );
                } else if nt == Block::WATER as u8 {
                    self.set_byte_wrapped(nx, ny, 0);
                    self.set_byte_wrapped(
                        x,
                        y,
                        tile_byte(Block::ROCK, x, y),
                    );
                }
            }
        }
    }

    /** §-$§: one tile's move(). `depth` is the recursive-displacement depth. */
    fn move_at(&mut self, i: usize, depth: usize, force: bool) -> bool {
        let b = self.data[i];

        if block_of(b) == Block::AIR as u8
            || (b & FLAG_MOVED != 0 && !force)
            || b & FLAG_SECURE != 0
        {
            return false;
        }

        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;

        let matter = matter_of(block_of(b));
        let mut moved = false;

        if matter == Matter::STATIC {
            // Base tile class §63§: unsupported solids fall straight down.
            moved = self.try_move(x, y, x, y + 1, depth, force);
        } else if matter == Matter::LIQUID {
            let side = if tendency_of(b) == TENDENCY_LEFT {
                -1
            } else {
                1
            };

            // §[C§: when the cell below is liquid and the path is clear, the
            // liquid escapes diagonally first; otherwise it falls straight
            // down, then steps sideways and retries the drop below.
            let below = block_of(self.byte_wrapped(x, y + 1));

            if matter_of(below) == Matter::LIQUID
                && (
                    block_of(self.byte_wrapped(x, y + 2)) != Block::AIR as u8
                    || block_of(self.byte_wrapped(x - side, y))
                        != Block::AIR as u8
                )
            {
                moved = self.try_move(
                    x,
                    y,
                    x + side,
                    y + 1,
                    depth,
                    force,
                );
            }

            if !moved {
                moved = self.try_move(x, y, x, y + 1, depth, force);
            }

            if !moved {
                let sx = x + side;

                if self.try_move(x, y, sx, y, depth, force) {
                    moved = true;
                    self.try_move(sx, y, sx, y + 1, depth, force);
                } else {
                    // §63§.§?8§ flips the alternating tendency when blocked.
                    self.data[i] = flip_tendency(self.data[i]);
                }
            }
        } else if matter == Matter::RISING {
            // §]!.move(): four conductor-gated phases, then a final climb.
            // C is §!F§ — only steel/water count as conductors.
            let d = if tendency_of(b) == TENDENCY_RIGHT {
                -1
            } else {
                1
            };

            let conductor = |t: u8| {
                t == Block::STEEL as u8 || t == Block::WATER as u8
            };

            let c = |this: &Self, cx: i32, cy: i32| {
                conductor(block_of(this.byte_wrapped(cx, cy)))
            };

            let mut r = false;
            let mut found = false;

            if c(self, x + d, y) {
                found = true;

                r = if c(self, x + d, y - 1) {
                    self.try_move(x, y, x, y - 1, depth, force)
                } else {
                    self.try_move(x, y, x + d, y - 1, depth, force)
                };
            }

            if !r && c(self, x, y + d) {
                found = true;

                r = if c(self, x + 1, y + d) {
                    self.try_move(x, y, x + 1, y, depth, force)
                } else {
                    self.try_move(x, y, x + 1, y + d, depth, force)
                };
            }

            if !r && c(self, x - d, y) {
                found = true;

                r = if c(self, x - d, y + 1) {
                    self.try_move(x, y, x, y + 1, depth, force)
                } else {
                    self.try_move(x, y, x - d, y + 1, depth, force)
                };
            }

            if !r && c(self, x, y - d) {
                found = true;

                r = if c(self, x - 1, y - d) {
                    self.try_move(x, y, x - 1, y, depth, force)
                } else {
                    self.try_move(x, y, x - 1, y - d, depth, force)
                };
            }

            if !r && !found {
                r = self.try_move(x, y, x, y - 1, depth, force);
            }

            if !r {
                self.data[i] = flip_tendency(self.data[i]);
            }

            moved = r;
        }

        moved
    }

    /** §]3§.moveTile. An occupied destination is displaced by recursively
     * calling the occupant's move() first; only liquids have a depth cap.
     * `force` mirrors the original's stepNum stamp on the displaced tile. */
    fn try_move(
        &mut self,
        fx: i32,
        fy: i32,
        tx: i32,
        ty: i32,
        depth: usize,
        force: bool,
    ) -> bool {
        let sx = self.wrap_x(fx);
        let sy = self.wrap_y(fy);

        let src = self.index_usize(sx, sy);
        let b = self.data[src];

        if block_of(b) == Block::AIR as u8
            || (b & FLAG_MOVED != 0 && !force)
        {
            return false;
        }

        let dx = self.wrap_x(tx);
        let dy = self.wrap_y(ty);

        let dst = self.index_usize(dx, dy);
        let occupant = self.data[dst];

        if block_of(occupant) != Block::AIR as u8 {
            if (
                matter_of(block_of(b)) == Matter::LIQUID && depth >= 5
            ) || occupant & (FLAG_SECURE | FLAG_MOVED) != 0
            {
                return false;
            }

            // Stamp the occupant before recursion, exactly like the original
            // sets dest.stepNum = current; this stops cycles and double moves.
            self.data[dst] = occupant | FLAG_MOVED;

            if !self.move_at(dst, depth + 1, true) {
                return false;
            }
        }

        self.data[dst] = b | FLAG_MOVED;
        self.clear_cell(fx, fy);

        true
    }

    /** §]3§.processVacatedTiles / §<<§ / §-E§. Only secure neighbours are
     * considered. A static neighbour whose support pointed at the hole is
     * merely unsecured (it falls on a later step); a liquid neighbour other
     * than the cell below the hole moves into the hole immediately. */
    fn process_vacated(&mut self) {
        // [offset to neighbour, direction from that neighbour to the hole]
        let checks: [(i32, i32, usize); 4] = [
            (0, -1, DIR_DOWN),
            (0, 1, DIR_UP),
            (-1, 0, DIR_RIGHT),
            (1, 0, DIR_LEFT),
        ];

        let mut k = 0;

        while k < self.vacated.len() {
            let hole = self.vacated[k];
            k += 1;

            if block_of(self.data[hole]) != Block::AIR as u8 {
                continue;
            }

            let x = (hole % self.width) as i32;
            let y = (hole / self.width) as i32;

            for &(ox, oy, dir) in &checks {
                let nx = self.wrap_x(x + ox);
                let ny = self.wrap_y(y + oy);

                let ni = self.index_usize(nx, ny);
                let b = self.data[ni];

                // §-E§ skips null and already-insecure neighbours.
                if b & FLAG_SECURE == 0 {
                    continue;
                }

                let matter = matter_of(block_of(b));

                if matter == Matter::STATIC {
                    // §50§ (support direction) is not stored in the byte;
                    // approximate it by checking for another secure static
                    // neighbour. Without one, unsecure this tile so that it
                    // falls on the next step.
                    let mut other = false;

                    for d2 in 0..4 {
                        let ax = self.wrap_x(nx as i32 + DX[d2]);
                        let ay = self.wrap_y(ny as i32 + DY[d2]);

                        if ax == x as usize && ay == y as usize {
                            continue;
                        }

                        let nb = self.byte_wrapped(ax as i32, ay as i32);

                        if nb & FLAG_SECURE == 0 {
                            continue;
                        }

                        let nm = matter_of(block_of(nb));

                        if nm == Matter::STATIC || nm == Matter::ANCHOR {
                            other = true;
                            break;
                        }
                    }

                    if !other {
                        self.data[ni] = b & !FLAG_SECURE;
                        self.vacated.push(ni);
                    }
                } else if matter == Matter::LIQUID && dir != DIR_UP {
                    self.data[ni] = b & !FLAG_SECURE;

                    let tendency = if (nx as i32) < x {
                        TENDENCY_LEFT
                    } else if (nx as i32) > x {
                        TENDENCY_RIGHT
                    } else {
                        tendency_of(b)
                    };

                    self.data[ni] = with_tendency(self.data[ni], tendency);

                    if self.try_move(nx as i32, ny as i32, x, y, 0, false) {
                        break;
                    }
                }
            }
        }
    }
}
