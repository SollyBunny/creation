#!/usr/bin/env -S node --experimental-strip-types

import { WebSocket, WebSocketServer } from "ws";
import { clamp } from "./public/src/math.ts";
import { MAX_CHAT_LENGTH, PLAYER_MAX_SPEED, PLAYER_STEP_MS, TYPES } from "./public/src/multi/constants.ts";
import { type ServerUpdateData, type ServerPlayerData } from "./public/src/multi/types.ts";

export const wss = new WebSocketServer({
    noServer: true,
});

const players: Map<number, ServerPlayer> = new Map();

function sendUpdates() {
    for (const player of players.values()) {
        const updates: ServerUpdateData[] = [];
        let updatesEmpty = true;
        for (const other of players.values()) {
            if (other === player) continue;
            if (!other.update) continue;
            updates.push({
                id: other.id,
                ...other.update,
            });
            updatesEmpty = false;
        }
        if (!updatesEmpty)
            player.send(TYPES.UPDATE, { updates });
    }
    for (const player of players.values()) {
        delete player.update;
    }
}

class ServerPlayer implements ServerPlayerData {
    ws: WebSocket;
    id: number;
    name: string = "?";
    hue: number = Math.floor(Math.random() * 360);
    x = 0;
    y = 16;
    xv = 0;
    yv = 0;
    lr = 0;
    ud = 0;
    psa = 0;
    update: Partial<ServerUpdateData> | undefined = undefined;

    send(type: number, data: Record<string, unknown>) {
        this.ws.send(JSON.stringify([ type, data ]));
    }

    broadcast(type: number, data: Record<string, unknown>) {
        const msg = JSON.stringify([ type, data ]);
        for (const player of players.values()) {
            if (player === this) continue;
            player.ws.send(msg);
        }
    }

    rawmsg(msg: WebSocket.RawData) {
        let type, data;
        try {
            [type, data] = JSON.parse(msg.toString());
        } catch {
            this.ws.close(1007, "Invalid JSON");
            return;
        }
        if (typeof data !== "object" || data === null || Array.isArray(data)) {
            this.ws.close(1007, "Invalid JSON");
            return;
        }
        try {
            this.msg(type, data);
        } catch (e) {
            console.error(e);
            this.ws.close(1011, "Server error");
        }
    }

    constructor(ws: WebSocket, id: number) {
        for (let i = 1; i < 100; ++i) {
            this.name = `Plank #${i}`;
            if (!players.values().find(p => p.name === this.name)) break;
        }

        this.ws = ws;
        this.id = id;
        this.join();
    }

    join() {
        this.ws.on("message", (msg) => { this.rawmsg(msg); });
        this.ws.once("close", () => { this.leave(); });

        players.set(this.id, this);
        console.log(`Connected ${this.id}`);

        this.broadcast(TYPES.JOIN, { id: this.id, name: this.name, hue: this.hue });
        this.send(TYPES.INIT, {
            id: this.id,
            updates: Array.from(players.entries().map(([id, playerData]) => ({
                id,
                name: playerData.name,
                hue: playerData.hue,
                x: playerData.x,
                y: playerData.y,
                xv: playerData.xv,
                yv: playerData.yv,
                ud: playerData.ud,
                lr: playerData.lr,
                psa: playerData.psa,
            }))) satisfies ServerUpdateData[]
        });
    }

    leave() {
        players.delete(this.id);
        console.log(`Disconnected ${this.id}`);

        this.broadcast(TYPES.LEAVE, { id: this.id });
    }

    msg(type: number, data: Record<string, unknown>) {
        if (type === TYPES.UPDATE) {
            let different = false;
            const prop = (k: keyof ServerPlayerData, f?: (v: number) => number) => {
                if (data[k] === undefined) return undefined;
                let v = Number(data[k]);
                if (!isFinite(v)) return undefined;
                if (v !== this[k])
                    different = true;
                v = f ? f(v) : v;
                this.update ??= {};
                this.update[k] = v;
            }
            prop("x");
            prop("y");
            prop("xv", v => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
            prop("yv", v => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
            prop("lr", v => clamp(Math.floor(v), -1, 1));
            prop("ud", v => clamp(Math.floor(v), -1, 1));
            if (!different)
                return;
            prop("psa", v => clamp(v, 0, PLAYER_STEP_MS * 2));
            // TODO batch together updates
            sendUpdates();
        } else if (type === TYPES.CHAT) {
            const msg = (data.msg as string | undefined)?.slice(0, MAX_CHAT_LENGTH);
            if (!msg) return;
            this.broadcast(TYPES.CHAT, { id: this.id, msg });
        }
    }
}

function newId() {
    for (let i = 0; i < 32; ++i) {
        if (players.has(i))
            continue;
        return i;
    }
}

wss.on("connection", (ws, req) => {
    const id = newId();
    if (id === undefined) {
        ws.close(1013, "Too many players");
        return;
    }
    new ServerPlayer(ws, id);
});

console.log("Server started");
