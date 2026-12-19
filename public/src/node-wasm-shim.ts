/** The generated wasm-bindgen-rayon glue touches `self` at module load. The
 * Node websocket server imports the same wasm module, so provide a harmless
 * browser-like global before that module is evaluated. In browsers `self`
 * already exists and this is a no-op. */
if (typeof self === "undefined" && typeof process !== "undefined") {
	const globals = globalThis as unknown as {
		self?: unknown;
		addEventListener?: () => void;
	};
	globals.self = globalThis;
	globals.addEventListener ??= () => {};
}
