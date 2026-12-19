use std::future::Future;
use std::task::{Context, Poll, RawWaker, RawWakerVTable, Waker};

use tile_simulation_wasm::{Block, World};

fn block_on<F: Future>(future: F) -> F::Output {
    fn noop(_: *const ()) {}
    fn clone(_: *const ()) -> RawWaker {
        RawWaker::new(std::ptr::null(), &VTABLE)
    }
    const VTABLE: RawWakerVTable = RawWakerVTable::new(clone, noop, noop, noop);

    let waker = unsafe { Waker::from_raw(RawWaker::new(std::ptr::null(), &VTABLE)) };
    let mut context = Context::from_waker(&waker);
    let mut future = Box::pin(future);

    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}

#[test]
fn step_hands_off_sim_and_replays_edits() {
    let world = World::new(16, 16, None).unwrap();
    for x in 0..16 {
        world.place(x, 15, Block::PLASMA);
    }
    world.place(8, 8, Block::DIRT);
    assert_eq!(world.get(8, 8), Block::DIRT as u8);

    let modified_before = world.modified();
    block_on(world.step());

    // The worker applied the queued edit and the sim's result was copied back,
    // so the block must have fallen instead of being resurrected by a replay.
    assert_eq!(world.get(8, 8), Block::AIR as u8);
    assert_eq!(world.get(8, 9), Block::DIRT as u8);
    assert!(world.modified() > modified_before);

    // A second step works because the sim was moved back, not lost, and the
    // world data keeps tracking the sim (no stale replayed block).
    block_on(world.step());
    assert_eq!(world.get(8, 8), Block::AIR as u8);
    assert_eq!(world.get(8, 9), Block::AIR as u8);
    assert_eq!(world.get(8, 10), Block::DIRT as u8);
}
