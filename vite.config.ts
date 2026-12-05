import { defineConfig } from "vite";
import type { Plugin } from "vite";

import { wss } from "./server.ts";

function websocketPlugin(): Plugin {
    return {
        name: "vite-websocket-server",

        configureServer(server) {
            server.httpServer?.on("upgrade", (request, socket, head) => {
                if (request.url === "/ws") {
                    wss.handleUpgrade(request, socket, head, (ws) => {
                        wss.emit("connection", ws, request);
                    });
                }
            });
        },

        closeBundle() {
            wss?.close();
        },
    };
}

export default defineConfig({
    root: "public",
    plugins: [websocketPlugin()],
    build: {
        sourcemap: true
    }
});
