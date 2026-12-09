#!/usr/bin/env -S node --experimental-strip-types

import { WebSocketServer, type WebSocket } from "ws";
import { clamp, wrap } from "./public/src/math.ts";
import {
	MAX_CHAT_LENGTH,
	MAX_NAME_LENGTH,
	PLAYER_MAX_SPEED,
	PLAYER_STEP_MS,
	SERVER_STEP_MS,
	WORLD_STEP_MS,
} from "./public/src/multi/shared.ts";
import {
	ClientMessage,
	ServerMessage,
	type PlayerData,
	type PlayerUpdate,
	type ServerUpdate,
} from "./public/src/proto/messages.ts";
import { Block, World } from "./public/src/world.ts";

const BLOCK_MIN = Math.min(...Object.values(Block).filter((i) => typeof i === "number"));
const BLOCK_MAX = Math.max(...Object.values(Block).filter((i) => typeof i === "number"));

class Room {
	world = new World(1024, 1024);
	players: Map<number, ServerPlayer> = new Map();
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
			const update: ServerUpdate = { updates: [], step: false };
			let updateEmpty = true;

			{
				const updates: PlayerUpdate[] = [];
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

			if (step) {
				update.step = true;
				updateEmpty = false;
			}

			if (!updateEmpty) player.send({ payload: { $case: "update", update } });
		}
		for (const player of this.players.values()) {
			if (!player.update) continue;
			Object.assign(player, player.update);
			delete player.update;
		}
		if (step) this.world.step();
	}

	constructor() {
		this.frameInterval = setInterval(() => {
			this.frame();
		}, SERVER_STEP_MS);
	}

	destroy() {
		clearInterval(this.frameInterval);
	}
}

class ServerPlayer implements PlayerData {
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
	update: Partial<PlayerUpdate> | undefined = undefined;

	send(msg: ServerMessage) {
		this.ws.send(ServerMessage.encode(msg).finish());
	}

	broadcast(msg: ServerMessage, myself?: boolean) {
		const buf = ServerMessage.encode(msg).finish();
		for (const player of this.room.players.values()) {
			if (!myself && player === this) continue;
			player.ws.send(buf);
		}
	}

	rawmsg(msg: WebSocket.RawData) {
		let payload: ClientMessage["payload"];
		try {
			const buffer = Buffer.isBuffer(msg)
				? msg
				: Array.isArray(msg)
					? Buffer.concat(msg)
					: Buffer.from(msg);
			payload = ClientMessage.decode(buffer).payload;
		} catch {
			this.ws.close(1007, "Invalid protobuf");
			return;
		}
		try {
			this.msg(payload);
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

	sync() {
		this.send({
			payload: {
				$case: "init",
				init: {
					id: this.id,
					world: {
						width: this.room.world.width,
						height: this.room.world.height,
						data: this.room.world.data,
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
				},
			},
		});
	}

	rename(name: string) {
		name = name.slice(0, MAX_NAME_LENGTH);
		if (!name) return;
		this.name = name;
		this.broadcast({ payload: { $case: "rename", rename: { id: this.id, name } } }, true);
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

		this.broadcast({
			payload: { $case: "join", join: { id: this.id, name: this.name, hue: this.hue } },
		});
	}

	leave() {
		this.room.players.delete(this.id);
		console.log(`Disconnected ${this.id}`);

		this.broadcast({ payload: { $case: "leave", leave: { id: this.id } } });
	}

	msg(payload: ClientMessage["payload"]) {
		switch (payload?.$case) {
			case "init": {
				const data = payload.init;
                this.update ??= {
                    x: data.x,
                    y: data.y,
                    xv: 0,
                    yv: 0,
                    ud: 0,
                    lr: 0,
                    psa: 0,
				};
                Object.assign(this, this.update);
				if (data.name !== "?" && this.name !== data.name) this.rename(data.name);
				this.sync();
				break;
			}
			case "update": {
				const data = payload.update;
				if (
					(["x", "y", "xv", "yv", "lr", "ud"] as const).find((k) => this[k] !== data[k])
				) {
					this.update ??= {};
					let different = false;
					const prop = (k: keyof PlayerData, f?: (v: number) => number) => {
						const raw = data[k];
						if (raw === undefined) return;
						let v = Number(raw);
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
				if (data.typing !== undefined) {
					this.update ??= {};
					this.update.typing = Boolean(data.typing);
				}
				if (data.blocks.length > 0) {
					for (const placement of data.blocks) {
						placement.x = wrap(placement.x, this.room.world.width);
						placement.y = wrap(placement.y, this.room.world.height);
						placement.block = clamp(placement.block, BLOCK_MIN, BLOCK_MAX);
						this.room.world.place(placement.x, placement.y, placement.block);
					}
					this.broadcast(
						{
							payload: {
								$case: "placement",
								placement: { id: this.id, blocks: data.blocks },
							},
						},
						true,
					);
				}
				break;
			}
			case "chat": {
				const msg = payload.chat.msg.slice(0, MAX_CHAT_LENGTH);
				if (!msg) return;
				this.broadcast({ payload: { $case: "chat", chat: { id: this.id, msg } } }, true);
				break;
			}
			case "rename": {
				this.rename(payload.rename.name);
				break;
			}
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
