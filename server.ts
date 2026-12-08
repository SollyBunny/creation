#!/usr/bin/env -S node --experimental-strip-types

import { BSON } from "bson";
import { WebSocket, WebSocketServer } from "ws";
import { clamp, wrap } from "./public/src/math.ts";
import {
	ClientMsg,
	MAX_CHAT_LENGTH,
	MAX_NAME_LENGTH,
	MsgType,
	PLAYER_MAX_SPEED,
	PLAYER_STEP_MS,
	ServerMsgMap,
	WORLD_STEP_MS,
	type ServerPlayerData,
	type ServerPlayerUpdate,
} from "./public/src/multi/shared.ts";
import { blockOf, World } from "./public/src/world.ts";

export const wss = new WebSocketServer({
	noServer: true,
});

const world = new World(1024, 1024);
const players: Map<number, ServerPlayer> = new Map();
// id, x, y, block
const pendingPlacements: number[] = [];
let worldStepAccumulator = 0;
let frameLastTime = performance.now();

function frame() {
	const now = performance.now();
	const dt = now - frameLastTime;
	frameLastTime = now;
	worldStepAccumulator += dt;
	const step = worldStepAccumulator >= WORLD_STEP_MS;
	worldStepAccumulator %= WORLD_STEP_MS;

	for (const player of players.values()) {
		const update: ServerMsgMap[MsgType.UPDATE] = {};
		let updateEmpty = true;

		{
			const updates: ServerPlayerUpdate[] = [];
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
			if (!updatesEmpty) {
				update.updates = updates;
				updateEmpty = false;
			}
		}

		if (pendingPlacements.length > 0) {
			update.blocks = pendingPlacements;
			updateEmpty = false;
		}

		if (step) {
			update.step = true;
			updateEmpty = false;
		}

		if (!updateEmpty) player.send(MsgType.UPDATE, update);
	}
	for (const player of players.values()) {
		if (!player.update) continue;
		Object.assign(player, player.update);
		delete player.update;
	}
	for (let i = 0; i < pendingPlacements.length /* empty */;) {
		const _id = pendingPlacements[i++];
		const x = pendingPlacements[i++];
		const y = pendingPlacements[i++];
		const block = pendingPlacements[i++];
		world.place(x, y, block);
	}
	pendingPlacements.length = 0;
	if (step) world.step();
}
setInterval(frame, PLAYER_STEP_MS * 2);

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
	update: Partial<ServerPlayerUpdate> | undefined = undefined;

	send<T extends keyof ServerMsgMap>(type: T, data: ServerMsgMap[T]) {
		const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
		this.ws.send(msg);
	}

	broadcast<T extends keyof ServerMsgMap>(type: T, data: ServerMsgMap[T], myself?: boolean) {
		const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
		for (const player of players.values()) {
			if (!myself && player === this) continue;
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
			if ((["x", "y", "xv", "yv", "lr", "ud"] as const).find((k) => this[k] !== data[k])) {
				this.update ??= {};
				let different = false;
				const prop = (k: keyof ServerPlayerData, f?: (v: number) => number) => {
					if (data[k] === undefined) return;
					let v = Number(data[k]);
					if (!isFinite(v)) return;
					v = f ? f(v) : v;
					if (v !== this[k]) different = true;
					this.update![k] = v;
				};
				prop("x", (v) => wrap(v, world.width));
				prop("y", (v) => wrap(v, world.height));
				prop("xv", (v) => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
				prop("yv", (v) => clamp(v, -PLAYER_MAX_SPEED, PLAYER_MAX_SPEED));
				prop("lr", (v) => clamp(Math.floor(v), -1, 1));
				prop("ud", (v) => clamp(Math.floor(v), -1, 1));
				if (different) {
					prop("psa", (v) => wrap(v, PLAYER_STEP_MS * 2));
				} else {
					delete this.update;
				}
			}
			if (data.blocks) {
				const b = data.blocks;
				const normalize = (v: any, f?: (v: number) => number) => {
					const n = Number(v);
					if (!isFinite(n)) return undefined;
					return f ? f(n) : n;
				};
				for (let i = 0; i < b.length /* empty */;) {
					const x = normalize(b[i++], (v) => wrap(v, world.width));
					const y = normalize(b[i++], (v) => wrap(v, world.height));
					const block = normalize(b[i++], blockOf);
					if (x === undefined || y === undefined || block === undefined) continue;
					pendingPlacements.push(this.id);
					pendingPlacements.push(x);
					pendingPlacements.push(y);
					pendingPlacements.push(block);
				}
			}
		} else if (type === MsgType.CHAT) {
			const msg = String(data.msg).slice(0, MAX_CHAT_LENGTH);
			if (!msg) return;
			this.broadcast(MsgType.CHAT, { id: this.id, msg }, true);
		} else if (type === MsgType.RENAME) {
			const name = String(data.name).slice(0, MAX_NAME_LENGTH);
			if (!name) return;
			this.name = name;
			this.broadcast(MsgType.RENAME, { id: this.id, name }, true);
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
