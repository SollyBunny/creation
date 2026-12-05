export function clamp(value: number, lo: number, hi: number) {
    return value < lo ? lo : value > hi ? hi : value;
}

export function wrap(value: number, size: number) {
    return ((value % size) + size) % size;
}

export function wrappedDelta(delta: number, size: number) {
    const half = Math.floor(size / 2);
    return wrap(delta + half, size) - half;
}
