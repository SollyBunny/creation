export function clamp(value, lo, hi) {
    return value < lo ? lo : value > hi ? hi : value;
}

export function wrap(value, size) {
    return ((value % size) + size) % size;
}

export function wrappedDelta(delta, size) {
    const half = Math.floor(size / 2);
    return wrap(delta + half, size) - half;
}
