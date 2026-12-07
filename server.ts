#!/usr/bin/env -S node --experimental-strip-types

import { BSON } from "bson";
import { WebSocket, WebSocketServer } from "ws";
import { clamp } from "./public/src/math.ts";
import {
	ClientMsg,
	MAX_CHAT_LENGTH,
	MsgServerMap,
	MsgType,
	PLAYER_MAX_SPEED,
	PLAYER_STEP_MS,
	type ServerPlayerData,
	type ServerUpdateData,
} from "./public/src/multi/shared.ts";
import { World } from "./public/src/world.ts";

export const wss = new WebSocketServer({
	noServer: true,
});

const world = new World(256, 256);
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
		if (!updatesEmpty) player.send(MsgType.UPDATE, { updates });
	}
	for (const player of players.values()) {
		delete player.update;
	}
}

let nextHue = Math.floor(Math.random() * 360);

class ServerPlayer implements ServerPlayerData {
	ws: WebSocket;
	id: number;
	name: string = "?";
	hue: number = nextHue;
	x = 0;
	y = 0;
	xv = 0;
	yv = 0;
	lr = 0;
	ud = 0;
	psa = 0;
	update: Partial<ServerUpdateData> | undefined = undefined;

	send<T extends keyof MsgServerMap>(type: T, data: MsgServerMap[T]) {
        const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
        this.ws.send(msg);
	}

	broadcast<T extends keyof MsgServerMap>(type: T, data: MsgServerMap[T]) {
		const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
		for (const player of players.values()) {
			if (player === this) continue;
			player.ws.send(msg);
		}
	}

	rawmsg(msg: WebSocket.RawData) {
		let type, data;
		try {
			const buffer = Buffer.isBuffer(msg)
				? msg
				: Array.isArray(msg)
					? Buffer.concat(msg)
					: Buffer.from(msg);
			const res = BSON.deserialize(buffer);
			type = res.t;
			data = res.d;
		} catch {
			this.ws.close(1007, "Invalid JSON");
			return;
		}
		if (typeof data !== "object" || data === null || Array.isArray(data)) {
			this.ws.close(1007, "Invalid JSON");
			return;
		}
		try {
			this.msg({ type, data } as ClientMsg);
		} catch (e) {
			console.error(e);
			this.ws.close(1011, "Server error");
		}
	}

	constructor(ws: WebSocket, id: number) {
		for (let i = 1; i < 100; ++i) {
			this.name = `Plank #${i}`;
			if (!players.values().find((p) => p.name === this.name)) break;
		}
		nextHue = (nextHue + 10 + Math.random() * 200) % 360;

		this.ws = ws;
		this.id = id;
		this.join();
	}

	join() {
		this.ws.on("message", (msg) => {
			this.rawmsg(msg);
		});
		this.ws.once("close", () => {
			this.leave();
		});

		players.set(this.id, this);
		console.log(`Connected ${this.id}`);

		this.broadcast(MsgType.JOIN, { id: this.id, name: this.name, hue: this.hue });
		this.send(MsgType.INIT, {
			id: this.id,
			world: {
				w: world.width,
				h: world.height,
				d: world.data,
			},
			updates: Array.from(
				players.entries().map(([id, playerData]) => ({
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
				})),
			),
		});
	}

	leave() {
		players.delete(this.id);
		console.log(`Disconnected ${this.id}`);

		this.broadcast(MsgType.LEAVE, { id: this.id });
	}

	msg({ type, data }: ClientMsg) {
		if (type === MsgType.UPDATE) {
            if ((["x", "y", "xv", "yv", "lr", "ud"] as const).find(k => this[k] !== data[k])) {
                this.update ??= {};
                const prop = (k: keyof ServerPlayerData, f?: (v: number) => number) => {
                    if (data[k] === undefined) return;
                    let v = Number(data[k]);
                    if (!isFinite(v)) return;
                    v = f ? f(v) : v;
                    this.update![k] = v;
                };
                prop("x");
    			prop("y");
    			prop("xv", (v) => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
    			prop("yv", (v) => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
    			prop("lr", (v) => clamp(Math.floor(v), -1, 1));
    			prop("ud", (v) => clamp(Math.floor(v), -1, 1));
    			prop("psa", (v) => clamp(v, 0, PLAYER_STEP_MS * 2));
            }
            if (data.blocks) {
                for (const [x, y, block] of data.blocks)
                    world.place(x, y, block);
            }
			// TODO batch together updates
			sendUpdates();
		} else if (type === MsgType.CHAT) {
			const msg = (data.msg as string | undefined)?.slice(0, MAX_CHAT_LENGTH);
			if (!msg) return;
			this.broadcast(MsgType.CHAT, { id: this.id, msg });
		}
	}
}

function newId() {
	for (let i = 0; i < 32; ++i) {
		if (players.has(i)) continue;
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
