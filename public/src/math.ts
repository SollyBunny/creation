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

export function hash(str: String) {
    let h = 0;
    for (let i = 0; i < str.length; i++)
        h = Math.imul(31, h) + str.charCodeAt(i) | 0;
    return h >>> 0;
}
