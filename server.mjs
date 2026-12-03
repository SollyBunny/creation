#!/usr/bin/env node

import { WebSocketServer } from "ws";
import express from "express";
import { TYPES } from "./public/src/multi/constants.mjs";

const app = express();

app.use(express.static("public", {
    maxAge: "1d",
    etag: true,
    lastModified: true,
    index: "index.html"
}));

const server = app.listen(4312);

const wss = new WebSocketServer({ server });

const clients = new Set();

wss.on("connection", (ws, req) => {
    const client = {
        ws,
        send: (type, data) => ws.send(JSON.stringify([type, data])),
        name: performance.now().toString(),
        x: 0,
        y: 16,
        vx: 0,
        vy: 0,
        lr: 0,
        ud: 0,
    };

    clients.add(client);
    console.log("Client connected");
    client.send(TYPES.INIT, "Hello!");

    ws.on("message", (msg) => {
        let type, data;
        try {
            [type, data] = JSON.parse(msg.buffer);
        } catch {
            return;
        }
        for (const c of clients) {
            if (c == client)
                continue;
            c.send(type, data);
        }
    });

    ws.once("close", () => {
        clients.delete(client);
        console.log("Client disconnected");
    });
});
