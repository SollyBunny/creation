#!/usr/bin/env node

import { WebSocketServer } from "ws";
import express from "express";
import { PLAYER_STEP_MS, TYPES } from "./public/src/multi/constants.mjs";
import { clamp } from "./public/src/math.mjs";

const app = express();

app.use(express.static("public", {
    maxAge: "1d",
    etag: true,
    lastModified: true,
    index: "index.html"
}));

const server = app.listen(4312);

const wss = new WebSocketServer({ server });

const players = {};
let updates = {};
function newId() {
    for (let i = 0; i < 32; ++i) {
        if (players[i])
            continue;
        return i;
    }
}

function onopen(player) {
    players[player.id] = player;
    updates[player.id] = { name: player.name };
    player.send(TYPES.INIT, {
        id: player.id,
        psa: performance.now() % PLAYER_STEP_MS,
        players: Object.entries(players).map(([id, playerData]) => ([
            id, {
                name: playerData.name,
                x: playerData.x,
                y: playerData.y,
                xv: playerData.xv,
                yv: playerData.yv,
                ud: playerData.ud,
                lr: playerData.lr,
            }
        ]))
    })
    console.log(`Connected ${player.id}`);
}

function onclose(player) {
    delete players[player.id];
    delete updates[player.id];
    console.log(`Disconnected ${player.id}`);
}

function onmessage(player, type, data) {
    if (type === TYPES.UPDATE) {
        updates[player.id] ??= {};
        function prop(key, normalize) {
            let value = Number(data[key]);
            if (!isFinite) value = undefined;
            value = value === undefined ? updates[player.id][key] : normalize(data[key]);
            if (value !== player[key])
                updates[player.id][key] = value;
        }
        prop("x", i => i);
        prop("y", i => i);
        prop("vx", i => i);
        prop("vy", i => i);
        prop("lr", i => clamp(Math.floor(i), -1, 1));
        prop("ud", i => clamp(Math.floor(i), -1, 1));
        // TODO batch together updates
        for (const [id, update] of Object.entries(updates)) {
            if (Object.values(update).length === 0)
                delete updates[id];
        }
        for (const other of Object.values(players)) {
            const updatesWithoutMe = {};
            for (const [id, update] of Object.entries(updates)) {
                if (id === player.id) continue;
                const updateKeys = Object.keys(update);
                if (updateKeys.includes("lr") || updateKeys.includes("ud"))
                    updatesWithoutMe[id] = update;
            }
            if (Object.keys(updatesWithoutMe).length > 0)
                other.send(TYPES.UPDATE, {
                    psa: performance.now() % PLAYER_STEP_MS,
                    players: updatesWithoutMe
                });
        }
        for (const [id, playerData] of Object.entries(updates)) {
            for (const [key, value] of Object.entries(playerData))
                players[id][key] = value;
        }
        for (const [id, update] of Object.entries(updates)) {
            const updateKeys = Object.keys(update);
            if (updateKeys.includes("lr") || updateKeys.includes("ud"))
                delete updates[id];
        }
    }
}

wss.on("connection", (ws, req) => {
    const id = newId();
    if (id === undefined) {
        ws.close(1013, "Too many players");
        return;
    }

    const player = {
        id,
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

    onopen(player);

    ws.on("message", (msg) => {
        let type, data;
        try {
            [type, data] = JSON.parse(msg.toString());
        } catch {
            ws.close(1007, "Invalid JSON");
            return;
        }
        onmessage(player, type, data);
    });

    ws.once("close", () => {
        onclose(player);
    });
});
