import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import type { Plugin } from "vite";
import { defineConfig } from "vite";

import createServer from "./server.ts";

const pathAbs = (...args: string[]) => path.resolve(import.meta.dirname, ...args);

function websocketPlugin(): Plugin {
	return {
		name: "vite-websocket-server",

        configureServer(server) {
            const wss = createServer();
			server.httpServer?.on("upgrade", (request, socket, head) => {
				const pathname = new URL(request.url ?? "/", "http://localhost").pathname;

				if (pathname !== "/ws") return;

				wss.handleUpgrade(request, socket, head, (ws) => {
					wss.emit("connection", ws, request);
				});
			});
		},
	};
}

function wasmPlugin(): Plugin {

	const src = pathAbs("wasm");
	const out = pathAbs("public", "src", "wasm");
	const stamp = path.join(out, ".build-hash");

	async function fingerprint(): Promise<string> {
		const hash = createHash("sha256");

		async function walk(dir: string) {
			const entries = await fs.readdir(dir, {
				withFileTypes: true,
			});

			entries.sort((a, b) => a.name.localeCompare(b.name));

			for (const entry of entries) {
				const fullPath = path.join(dir, entry.name);

				if (entry.isDirectory()) {
					if (entry.name === "target") continue;
					await walk(fullPath);
				} else if (entry.isFile() && /\.(rs|toml)$/.test(entry.name)) {
					const relative = path.relative(src, fullPath);
					const content = await fs.readFile(fullPath);

					hash.update(relative);
					hash.update(content);
				}
			}
		}

		await walk(src);
		return hash.digest("hex");
	}

	async function rebuild() {
		const newStamp = await fingerprint();

		let oldStamp: string | undefined;

		try {
			oldStamp = await fs.readFile(stamp, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}

		if (oldStamp === newStamp)
			return false;

		console.log("WASM sources changed, rebuilding...");

		try {
			await build();
			await fs.mkdir(out, { recursive: true });
			await fs.writeFile(stamp, newStamp);
			console.log("WASM build completed.");
			return true;
		} catch (error) {
			console.error("WASM rebuild failed:", error);
			return false;
		}
	}

	function build(): Promise<void> {
		return new Promise((resolve, reject) => {
			const child = spawn("wasm-pack", ["build", "--target", "web", "--out-dir", out], {
				cwd: src,
				stdio: "inherit",
			});

			child.once("error", reject);

			child.once("close", (code) => {
				if (code !== 0) {
					reject(new Error(`wasm-pack exited with code ${code}`));
				} else {
					resolve();
				}
			});
		});
	}

	return {
		name: "vite-wasm-watcher",

		configureServer(server) {
			void (async () => {
				const { default: chokidar } = await import("chokidar");

				const watcher = chokidar.watch(src, {
					ignoreInitial: true,
					persistent: false,
					ignored: (file) => file.split(path.sep).includes("target"),
				});

				watcher.on("ready", () => {
					console.log("WASM watch ready");
				});

				watcher.on("error", (error) => {
					console.error("WASM watch error:", error);
				});

				let working: Promise<any> | undefined;

				watcher.on("all", async (event, file) => {
					await working;
					let done!: () => void;
					working = new Promise<void>((resolve) => (done = resolve));
					if (!["change", "add", "unlink"].includes(event)) {
						return;
					}

					if (![".rs", ".toml"].includes(path.extname(file))) {
						return;
					}

					if (!(await rebuild())) {
						done();
						return;
					}

					await watcher.close();
					await server.restart();
				});

				server.httpServer?.once("close", () => {
					void watcher.close();
				});
			})().catch((error) => {
				console.error("Failed to initialize WASM watcher:", error);
			});
		},

		async buildStart() {
            await rebuild();
		},
	};
}

export default defineConfig({
	root: "public",

	plugins: [websocketPlugin(), wasmPlugin()],

	server: {
		allowedHosts: true,

		watch: {
			ignored: ["**/src/wasm/**"],
		},
	},

	build: {
		outDir: pathAbs("dist"),
		sourcemap: true,
	},
});
