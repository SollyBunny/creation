#!/usr/bin/env -S node --experimental-strip-types

import { BSON } from "bson";
import { WebSocketServer, type WebSocket } from "ws";
import { clamp, wrap } from "./public/src/math.ts";
import {
	MAX_CHAT_LENGTH,
	MAX_NAME_LENGTH,
	MsgType,
	PLAYER_MAX_SPEED,
	PLAYER_STEP_MS,
	WORLD_STEP_MS,
	type ClientMsg,
	type ServerMsgMap,
	type ServerPlayerData,
	type ServerPlayerUpdate,
} from "./public/src/multi/shared.ts";
import { Block, World } from "./public/src/world.ts";

const BLOCK_MIN = Math.min(...Object.values(Block).filter((i) => typeof i === "number"));
const BLOCK_MAX = Math.max(...Object.values(Block).filter((i) => typeof i === "number"));

class Room {
	world = new World(1024, 1024);
	players: Map<number, ServerPlayer> = new Map();
	// id, x, y, block
	pendingPlacements: number[] = [];
	worldStepAccumulator = 0;
	frameLastTime = performance.now();
	nextHue = Math.floor(Math.random() * 360);
	frameInterval: NodeJS.Timeout;

	frame() {
		const now = performance.now();
		const dt = now - this.frameLastTime;
		this.frameLastTime = now;
		this.worldStepAccumulator += dt;
		const step = this.worldStepAccumulator >= WORLD_STEP_MS;
		this.worldStepAccumulator %= WORLD_STEP_MS;

		for (const player of this.players.values()) {
			const update: ServerMsgMap[MsgType.UPDATE] = {};
			let updateEmpty = true;

			{
				const updates: ServerPlayerUpdate[] = [];
				let updatesEmpty = true;
				for (const other of this.players.values()) {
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

			if (this.pendingPlacements.length > 0) {
				update.blocks = this.pendingPlacements;
				updateEmpty = false;
			}

			if (step) {
				update.step = true;
				updateEmpty = false;
			}

			if (!updateEmpty) player.send(MsgType.UPDATE, update);
		}
		for (const player of this.players.values()) {
			if (!player.update) continue;
			Object.assign(player, player.update);
			delete player.update;
		}
		for (let i = 0; i < this.pendingPlacements.length /* empty */;) {
			const _id = this.pendingPlacements[i++];
			const x = this.pendingPlacements[i++];
			const y = this.pendingPlacements[i++];
			const block = this.pendingPlacements[i++];
			this.world.place(x, y, block);
		}
		this.pendingPlacements.length = 0;
		if (step) this.world.step();
	}

	constructor() {
		this.frameInterval = setInterval(() => {
			this.frame();
		}, PLAYER_STEP_MS * 2);
	}

	destroy() {
		clearInterval(this.frameInterval);
	}
}

class ServerPlayer implements ServerPlayerData {
	room: Room;
	ws: WebSocket;
	id: number;
	name: string = "?";
	hue: number;
	x = 0;
	y = 0;
	xv = 0;
	yv = 0;
	lr = 0;
	ud = 0;
    psa = 0;
    typing = false;
	update: Partial<ServerPlayerUpdate> | undefined = undefined;

	send<T extends keyof ServerMsgMap>(type: T, data: ServerMsgMap[T]) {
		const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
		this.ws.send(msg);
	}

	broadcast<T extends keyof ServerMsgMap>(type: T, data: ServerMsgMap[T], myself?: boolean) {
		const msg = BSON.serialize({ t: type, d: data }, { ignoreUndefined: true });
		for (const player of this.room.players.values()) {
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

	constructor(room: Room, ws: WebSocket, id: number) {
		this.room = room;
		for (let i = 1; i < 100; ++i) {
			this.name = `Plank #${i}`;
			if (!room.players.values().find((p) => p.name === this.name)) break;
		}
		this.hue = room.nextHue;
		room.nextHue = (room.nextHue + 10 + Math.random() * 200) % 360;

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

		this.room.players.set(this.id, this);
		console.log(`Connected ${this.id}`);

		this.broadcast(MsgType.JOIN, { id: this.id, name: this.name, hue: this.hue });
		this.send(MsgType.INIT, {
			id: this.id,
			world: {
				w: this.room.world.width,
				h: this.room.world.height,
				d: this.room.world.data,
			},
			updates: Array.from(
				this.room.players.entries().map(([id, playerData]) => ({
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
		this.room.players.delete(this.id);
		console.log(`Disconnected ${this.id}`);

		this.broadcast(MsgType.LEAVE, { id: this.id });
	}

	msg({ type, data }: ClientMsg) {
		if (type === MsgType.UPDATE) {
			if ((["x", "y", "xv", "yv", "lr", "ud"] as const).find((k) => this[k] !== data[k])) {
				this.update ??= {};
				let different = false;
				const prop = (k: keyof ServerPlayerData, f?: (v: number) => number) => {
					if (!(k in data)) return;
					let v = Number(data[k]);
					if (!isFinite(v)) return;
					v = f ? f(v) : v;
					if (v !== this[k]) different = true;
					(this.update![k] as number) = v;
				};
				prop("x", (v) => wrap(v, this.room.world.width));
				prop("y", (v) => wrap(v, this.room.world.height));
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
            if ("typing" in data) {
                this.update ??= {};
                this.update.typing = Boolean(data.typing);
			}
			if ("blocks" in data) {
				const b = data.blocks;
				const normalize = (v: number, f?: (v: number) => number) => {
					v = Number(v);
					if (!isFinite(v)) return undefined;
					return f ? f(v) : v;
				};
				for (let i = 0; i < b.length /* empty */;) {
					const x = normalize(b[i++], (v) => wrap(v, this.room.world.width));
					const y = normalize(b[i++], (v) => wrap(v, this.room.world.height));
					const block = normalize(b[i++], (v) => clamp(v, BLOCK_MIN, BLOCK_MAX));
					if (x === undefined || y === undefined || block === undefined) continue;
					this.room.pendingPlacements.push(this.id);
					this.room.pendingPlacements.push(x);
					this.room.pendingPlacements.push(y);
					this.room.pendingPlacements.push(block);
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

export default function server() {
	const wss = new WebSocketServer({
		noServer: true,
	});

	const room = new Room();

	function newId() {
		for (let i = 0; i < 32; ++i) {
			if (room.players.has(i)) continue;
			return i;
		}
	}

	wss.on("connection", (ws, _req) => {
		const id = newId();
		if (id === undefined) {
			ws.close(1013, "Too many players");
			return;
		}
		new ServerPlayer(room, ws, id);
	});

	wss.on("close", () => {
		room.destroy();
	});

	console.log("Server started");

	return wss;
}
