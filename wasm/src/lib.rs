use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicBool, Ordering};

use js_sys::Uint8Array;
use wasm_bindgen::prelude::*;
use wasm_bindgen_rayon::init_thread_pool;
use rayon::spawn;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

/// Set once the rayon pool is up. The websocket server runs the same module in
/// Node, where web workers don't exist; there `step` runs inline instead.
static WORKERS_READY: AtomicBool = AtomicBool::new(false);

fn in_node() -> bool {
    js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("process"))
        .map(|process| !process.is_undefined() && !process.is_null())
        .unwrap_or(false)
}

#[wasm_bindgen]
pub async fn main() -> Result<(), JsValue> {
    if in_node() {
        return Ok(());
    }
    init_thread_pool(4).await?;
    WORKERS_READY.store(true, Ordering::SeqCst);
    Ok(())
}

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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Matter {
    AIR,
    ANCHOR,
    STATIC,
    LIQUID,
    RISING,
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

struct WorldSim {
    width: usize,
    height: usize,
    data: Vec<u8>,

    // Security flood deduplication.
    queued: Vec<u8>,

    // Scratch data for the current step.
    work: Vec<usize>,
    active: Vec<usize>,
    vacated: Vec<usize>,

    // Vacancies created by edits between steps.
    pending_vacated: Vec<usize>,

    // Sparse scheduler.
    //
    // candidate_mark prevents duplicate entries in next_active.
    // next_active is the candidate list for the following step.
    candidate_mark: Vec<u8>,
    next_active: Vec<usize>,

    // Cells stamped with FLAG_MOVED during the current step.
    // Only these cells need their flag cleared next step.
    moved_cells: Vec<usize>,
}

struct PendingPlace {
    i: usize,
    byte: u8,
}

/// Interior mutability is deliberate: an async method borrows `self` for the
/// whole promise, so `step()` must only need `&self`. Otherwise wasm-bindgen
/// holds an exclusive borrow while the sim is on the worker and every getter
/// (and `place`) throws "recursive use of an object detected".
#[wasm_bindgen]
pub struct World {
    width: usize,
    height: usize,
    data: RefCell<Vec<u8>>,
    modified: Cell<u8>,

    pending_places: RefCell<Vec<PendingPlace>>,

    sim: RefCell<Option<WorldSim>>,
}

#[wasm_bindgen]
impl World {
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, data: Option<Uint8Array>) -> Result<World, JsValue> {
        if width == 0 || height == 0 {
            return Err(JsValue::from_str("World dimensions must be non-zero"));
        }

        let len = width
            .checked_mul(height)
            .ok_or_else(|| JsValue::from_str("World dimensions overflow"))?;

        if data
            .as_ref()
            .is_some_and(|data| data.length() != len)
        {
            return Err(JsValue::from_str("Input data doesn't match dimensions"));
        }

        let make_platform = data.is_none();

        let data = match data {
            Some(data) => data.to_vec(),
            None => vec![0; len as usize],
        };

        let mut sim = WorldSim {
            width: width as usize,
            height: height as usize,
            data: data.to_owned(),

            queued: vec![0; len as usize],

            work: Vec::new(),
            active: Vec::new(),
            vacated: Vec::new(),
            pending_vacated: Vec::new(),

            candidate_mark: vec![0; len as usize],
            next_active: Vec::new(),
            moved_cells: Vec::new(),
        };

        sim.scan();

        let world = World {
            width: width as usize,
            height: height as usize,
            modified: Cell::new(0),
            pending_places: RefCell::new(Vec::new()),
            sim: RefCell::new(Some(sim)),
            data: RefCell::new(data),
        };

        if make_platform {
            for x in -4..4 {
                world.place(wrap(x, world.width) as i32, 10, Block::PLASMA);
            }
        }

        Ok(world)
    }

    #[wasm_bindgen(getter)]
    pub fn data(&self) -> Uint8Array {
        unsafe { Uint8Array::view(self.data.borrow().as_slice()) }
    }

    #[wasm_bindgen(getter)]
    pub fn modified(&self) -> u8 {
        self.modified.get()
    }

    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.width as u32
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.height as u32
    }

    /// Place a block, bounds checked
    pub fn place(&self, x: i32, y: i32, block: Block) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }

        self.modified.set(self.modified.get().wrapping_add(1));

        let i = y as usize * self.width + x as usize;
        let byte = tile_byte(block, x, y);

        self.pending_places.borrow_mut().push(PendingPlace { i, byte });
        self.data.borrow_mut()[i] = byte;
    }

    /// Get a block, bounds checked
    pub fn get(&self, x: i32, y: i32) -> u8 {
        if x < 0 || x >= self.width as i32 || y < 0 || y >= self.height as i32 {
            0
        } else {
            block_of(self.data.borrow()[y as usize * self.width + x as usize])
        }
    }

    /// Get a block, coordinates are wrapped
    #[wasm_bindgen(js_name = getWrapped)]
    pub fn get_wrapped(&self, x: i32, y: i32) -> u8 {
        let i = wrap(y, self.height) * self.width + wrap(x, self.width);
        block_of(self.data.borrow()[i as usize])
    }


    /// Run one simulation tick on a worker thread without blocking the caller.
    ///
    /// The sim is handed off (not cloned) to the rayon pool, which runs on web
    /// workers in the browser, and moved back when it is done. Local edits are
    /// replayed on top of the result so painting always wins over the sim.
    #[wasm_bindgen]
    pub async fn step(&self) {
        // `sim` is absent only while a previous step is still on the worker.
        // Skip this tick and let that one pick up the queued edits.
        let Some(mut sim) = self.sim.borrow_mut().take() else {
            return;
        };

        // Hand the queued edits to the worker and clear our copy. They are now
        // part of the sim's state, so replaying them after the copy would
        // resurrect blocks the sim has already moved.
        let pending_places = std::mem::take(&mut *self.pending_places.borrow_mut());

        let sim = if WORKERS_READY.load(Ordering::SeqCst) {
            let (tx, rx) = async_channel::bounded(1);

            spawn(move || {
                sim.step(pending_places);
                let _ = tx.try_send(sim);
            });

            match rx.recv().await {
                Ok(sim) => sim,
                Err(_) => return, // the worker went away with the sim
            }
        } else {
            // Node has no web workers (the websocket server uses this module).
            sim.step(pending_places);
            sim
        };

        *self.sim.borrow_mut() = Some(sim);

        // Copy into the existing buffer: JS holds `Uint8Array` views into it.
        let sim = self.sim.borrow();
        self.data
            .borrow_mut()
            .copy_from_slice(&sim.as_ref().expect("sim was just restored").data);
        drop(sim);

        // Only edits made while the worker was running are still pending.
        // They were not given to the sim, so restore them on top of its
        // result and leave them queued for the next step.
        let pending = self.pending_places.borrow();
        let mut data = self.data.borrow_mut();
        for PendingPlace { i, byte } in &*pending {
            data[*i] = *byte;
        }

        self.modified.set(self.modified.get().wrapping_add(1));
    }
}

impl WorldSim {
    /// Seed the sparse scheduler from the initial world.
    /// This is a one-time scan, not a per-step scan.
    fn scan(&mut self) {
        for i in 0..self.data.len() {
            let b = self.data[i];

            if block_of(b) != Block::AIR as u8 && b & FLAG_SECURE == 0 {
                self.schedule_candidate(i);
            }

            if b & FLAG_MOVED != 0 {
                self.moved_cells.push(i);
            }
        }
    }

    /// One simulation tick:
    /// reactions -> security flood -> movement -> vacancy cascade.
    fn step(&mut self, pending_places: Vec<PendingPlace>) {
        self.vacated.clear();
        for PendingPlace { i, byte } in pending_places {
            let old = self.data[i];

            self.write_index(i, byte);

            if block_of(old) != Block::AIR as u8 {
                self.vacated.push(i);
            }
        }

        // Clear MOVED only on cells stamped during the previous step.
        for &i in &self.moved_cells {
            self.data[i] &= !FLAG_MOVED;
        }

        self.moved_cells.clear();

        self.pending_vacated.clear();

        // The previous step's candidates become this step's active list.
        std::mem::swap(&mut self.active, &mut self.next_active);
        self.next_active.clear();

        // Release their marks so mutations during this step can schedule
        // them again for the following step.
        for &i in &self.active {
            self.candidate_mark[i] = 0;
        }

        // Discard stale candidates that are now empty or secure.
        let mut k = 0;

        while k < self.active.len() {
            let i = self.active[k];
            let b = self.data[i];

            if block_of(b) == Block::AIR as u8 || b & FLAG_SECURE != 0 {
                self.active.swap_remove(k);
            } else {
                k += 1;
            }
        }

        // Match the original x-major, top-to-bottom order.
        self.active.sort_unstable_by_key(|&i| {
            let x = i % self.width;
            let y = i / self.width;
            x * self.height + y
        });

        // Reactions.
        let active_len = self.active.len();

        for k in 0..active_len {
            self.react(self.active[k]);
        }

        // Security propagation.
        self.security_flood();

        // Movement. Keep the same active-list snapshot behavior as the
        // original implementation.
        let active_len = self.active.len();

        for k in 0..active_len {
            self.move_at(self.active[k], 0, false);
        }

        // Process cells emptied during reactions or movement.
        self.process_vacated();

        // Every still-insecure active tile must get another turn,
        // even if it did not change during this step.
        for k in 0..self.active.len() {
            let i = self.active[k];
            let b = self.data[i];

            if block_of(b) != Block::AIR as u8 && b & FLAG_SECURE == 0 {
                self.schedule_candidate(i);
            }
        }

        // Remove candidates that are now empty or secure.
        k = 0;

        while k < self.next_active.len() {
            let i = self.next_active[k];
            let b = self.data[i];

            if block_of(b) == Block::AIR as u8 || b & FLAG_SECURE != 0 {
                self.next_active.swap_remove(k);
                self.candidate_mark[i] = 0;
            } else {
                k += 1;
            }
        }

        // Restore the original traversal order for the next step.
        self.next_active.sort_unstable_by_key(|&i| {
            let x = i % self.width;
            let y = i / self.width;
            x * self.height + y
        });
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

    fn byte_wrapped(&self, x: i32, y: i32) -> u8 {
        self.data[self.index_usize(self.wrap_x(x), self.wrap_y(y))]
    }

    // Add a candidate once to the next step's queue.
    fn schedule_candidate(&mut self, i: usize) {
        if self.candidate_mark[i] == 0 {
            self.candidate_mark[i] = 1;
            self.next_active.push(i);
        }
    }

    // A changed cell can affect its own behavior and its four neighbours.
    fn schedule_neighborhood(&mut self, i: usize) {
        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;

        self.schedule_candidate(i);

        let left = self.index_usize(self.wrap_x(x - 1), self.wrap_y(y));

        let right = self.index_usize(self.wrap_x(x + 1), self.wrap_y(y));

        let up = self.index_usize(self.wrap_x(x), self.wrap_y(y - 1));

        let down = self.index_usize(self.wrap_x(x), self.wrap_y(y + 1));

        self.schedule_candidate(left);
        self.schedule_candidate(right);
        self.schedule_candidate(up);
        self.schedule_candidate(down);
    }

    // All simulation writes go through this function so the sparse
    // scheduler can observe changes.
    fn write_index(&mut self, i: usize, byte: u8) {
        if self.data[i] == byte {
            return;
        }

        self.data[i] = byte;
        self.schedule_neighborhood(i);
    }

    fn set_byte_wrapped(&mut self, x: i32, y: i32, byte: u8) {
        let i = self.index_usize(self.wrap_x(x), self.wrap_y(y));

        if byte == 0 && self.data[i] != 0 {
            self.vacated.push(i);
        }

        self.write_index(i, byte);
    }

    fn clear_cell(&mut self, x: i32, y: i32) {
        self.set_byte_wrapped(x, y, 0);
    }

    /// Transitive security flood.
    ///
    /// `work` contains the initial active cells plus any insecure,
    /// non-liquid neighbours discovered during propagation.
    fn security_flood(&mut self) {
        self.work.clear();

        // Do not clear the entire queued bitmap. Every marked cell is
        // stored in work, so we can reset only the touched entries later.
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

            if nb & FLAG_SECURE == 0 || matter_of(block_of(nb)) == Matter::LIQUID {
                continue;
            }

            let x = (idx % self.width) as i32;
            let y = (idx / self.width) as i32;

            self.native(x, y - 1);
            self.native(x, y + 1);
            self.native(x - 1, y);
            self.native(x + 1, y);
        }

        // Reset only cells that were visited or queued.
        for &idx in &self.work {
            self.queued[idx] = 0;
        }
    }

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
            let below = self.byte_wrapped(x, y + 1);

            secure = below & FLAG_SECURE != 0
                && block_of(self.byte_wrapped(x - 1, y)) != Block::AIR as u8
                && block_of(self.byte_wrapped(x + 1, y)) != Block::AIR as u8;
        } else if matter == Matter::RISING {
            let above = block_of(self.byte_wrapped(x, y - 1));

            if above != 0 && above != Block::STEEL as u8 && above != Block::WATER as u8 {
                self.clear_cell(x, y);
                return;
            }

            secure = false;
        }

        let updated = if secure {
            b | FLAG_SECURE
        } else {
            b & !FLAG_SECURE
        };

        self.write_index(i, updated);
    }

    fn react(&mut self, i: usize) {
        let b = self.data[i];
        let block = block_of(b);

        if block != Block::WATER as u8 && block != Block::LAVA as u8 {
            return;
        }

        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;

        for d in 0..4 {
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
                    self.set_byte_wrapped(x, y, tile_byte(Block::GRASS, x, y));
                } else if nt == Block::LAVA as u8 {
                    self.set_byte_wrapped(nx, ny, tile_byte(Block::ROCK, nx, ny));

                    self.clear_cell(x, y);
                }
            } else {
                if nt == Block::GRASS as u8 {
                    self.set_byte_wrapped(nx, ny, 0);
                } else if nt == Block::DIRT as u8 {
                    self.set_byte_wrapped(nx, ny, tile_byte(Block::LAVA, nx, ny));
                } else if nt == Block::WATER as u8 {
                    self.set_byte_wrapped(nx, ny, 0);

                    self.set_byte_wrapped(x, y, tile_byte(Block::ROCK, x, y));
                }
            }
        }
    }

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
            moved = self.try_move(x, y, x, y + 1, depth, force);
        } else if matter == Matter::LIQUID {
            let side = if tendency_of(b) == TENDENCY_LEFT {
                -1
            } else {
                1
            };

            let below = block_of(self.byte_wrapped(x, y + 1));

            if matter_of(below) == Matter::LIQUID
                && (block_of(self.byte_wrapped(x, y + 2)) != Block::AIR as u8
                    || block_of(self.byte_wrapped(x - side, y)) != Block::AIR as u8)
            {
                moved = self.try_move(x, y, x + side, y + 1, depth, force);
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
                    self.write_index(i, flip_tendency(self.data[i]));
                }
            }
        } else if matter == Matter::RISING {
            let d = if tendency_of(b) == TENDENCY_RIGHT {
                -1
            } else {
                1
            };

            let conductor = |t: u8| t == Block::STEEL as u8 || t == Block::WATER as u8;

            let c = |this: &Self, cx: i32, cy: i32| conductor(block_of(this.byte_wrapped(cx, cy)));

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
                self.write_index(i, flip_tendency(self.data[i]));
            }

            moved = r;
        }

        moved
    }

    fn try_move(&mut self, fx: i32, fy: i32, tx: i32, ty: i32, depth: usize, force: bool) -> bool {
        let sx = self.wrap_x(fx);
        let sy = self.wrap_y(fy);

        let src = self.index_usize(sx, sy);
        let b = self.data[src];

        if block_of(b) == Block::AIR as u8 || (b & FLAG_MOVED != 0 && !force) {
            return false;
        }

        let dx = self.wrap_x(tx);
        let dy = self.wrap_y(ty);

        let dst = self.index_usize(dx, dy);
        let occupant = self.data[dst];

        if block_of(occupant) != Block::AIR as u8 {
            if (matter_of(block_of(b)) == Matter::LIQUID && depth >= 5)
                || occupant & (FLAG_SECURE | FLAG_MOVED) != 0
            {
                return false;
            }

            // Preserve the original recursive displacement stamp.
            self.moved_cells.push(dst);
            self.write_index(dst, occupant | FLAG_MOVED);

            if !self.move_at(dst, depth + 1, true) {
                return false;
            }
        }

        self.moved_cells.push(dst);
        self.write_index(dst, b | FLAG_MOVED);

        self.clear_cell(fx, fy);

        true
    }

    fn process_vacated(&mut self) {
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

                if b & FLAG_SECURE == 0 {
                    continue;
                }

                let matter = matter_of(block_of(b));

                if matter == Matter::STATIC {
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
                        self.write_index(ni, b & !FLAG_SECURE);

                        self.vacated.push(ni);
                    }
                } else if matter == Matter::LIQUID && dir != DIR_UP {
                    self.write_index(ni, b & !FLAG_SECURE);

                    let tendency = if (nx as i32) < x {
                        TENDENCY_LEFT
                    } else if (nx as i32) > x {
                        TENDENCY_RIGHT
                    } else {
                        tendency_of(b)
                    };

                    self.write_index(ni, with_tendency(self.data[ni], tendency));

                    if self.try_move(nx as i32, ny as i32, x, y, 0, false) {
                        break;
                    }
                }
            }
        }
    }
}
