#!/usr/bin/env -S node --experimental-strip-types

import { WebSocketServer, type WebSocket } from "ws";
import { clamp, wrap } from "./public/src/math.ts";
import {
	MAX_CHAT_LENGTH,
	MAX_NAME_LENGTH,
	PLAYER_DEFAULT_NAME,
	PLAYER_MAX_SPEED,
	PLAYER_STEP_MS,
	SERVER_STEP_MS,
	WORLD_SIZE,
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

const rooms: Map<string, Room> = new Map();
function getRoom(id: string) {
	id = id.trim().toLowerCase().slice(0, MAX_NAME_LENGTH);
	if (!id) return;
	return rooms.getOrInsertComputed(id, () => new Room(id, id === "public"));
}

class Room {
	id: string;
	keepOpen: boolean;
	world = new World(WORLD_SIZE, WORLD_SIZE);
	players: Map<number, ServerPlayer> = new Map();
	worldStepAccumulator = 0;
	frameLastTime = performance.now();
	nextHue = Math.floor(Math.random() * 360);
	frameInterval: ReturnType<typeof setInterval> | undefined;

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

	constructor(id: string, keepOpen: boolean) {
		this.id = id;
		this.keepOpen = keepOpen;
	}

	join(player: ServerPlayer) {
		if (!this.frameInterval) {
			this.frameInterval = setInterval(() => {
				this.frame();
			}, SERVER_STEP_MS);
		}
		this.players.set(player.id, player);
		console.log(`${this.id}: Connected ${player.name}`);
	}

	leave(player: ServerPlayer) {
		this.players.delete(player.id);
		if (this.players.size === 0) {
			if (this.frameInterval) clearTimeout(this.frameInterval);
			this.frameInterval = undefined;
			if (!this.keepOpen) this.destroy();
		}
		console.log(`${this.id}: Disconnected ${player.name}`);
	}

	destroy() {
		if (this.frameInterval) clearTimeout(this.frameInterval);
		this.frameInterval = undefined;
		rooms.delete(this.id);
	}

	newId() {
		for (let i = 0; i < 64; ++i) {
			if (this.players.has(i)) continue;
			return i;
		}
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

	constructor(room: Room, ws: WebSocket, id: number, x: number, y: number, name: string) {
		this.room = room;
		this.ws = ws;
		this.id = id;
		this.x = wrap(x, this.room.world.width);
		this.y = wrap(y, this.room.world.height);
		this.rename(name);
		this.hue = room.nextHue;
		room.nextHue = (room.nextHue + 10 + Math.random() * 200) % 360;

		this.ws.once("close", () => this.leave());
		this.join();
		this.sync();
	}
	sync() {
		this.send({
			payload: {
				$case: "init",
				init: {
					id: this.id,
					room: this.room.id,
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
		name = name.trim().replaceAll(/\s+/g, " ").slice(0, MAX_NAME_LENGTH);
		if (!name) name = PLAYER_DEFAULT_NAME;
		let i = 1;
		while (this.room.players.values().find((p) => p !== this && p.name === name) && i < 100)
			name = name.replace(/(\s+)?([#\d]+)?$/, ` #${i++}`);
		if (this.name === name) return;
		this.name = name;
		this.broadcast({ payload: { $case: "rename", rename: { id: this.id, name } } }, true);
	}

	join() {
		this.broadcast({
			payload: { $case: "join", join: { id: this.id, x: this.x, y: this.y, name: this.name, hue: this.hue } },
		});
		this.room.join(this);
	}

	leave() {
		this.room.leave(this);
		this.broadcast({ payload: { $case: "leave", leave: { id: this.id } } });
	}

	msg(payload: ClientMessage["payload"]) {
		switch (payload?.$case) {
			case "init": {
				const data = payload.init;
				this.update = {
					x: data.x,
					y: data.y,
					xv: 0,
					yv: 0,
					ud: 0,
					lr: 0,
					psa: 0,
				};
				Object.assign(this, this.update);

				const room = getRoom(data.room);
				if (room && room !== this.room) {
					this.leave();
					this.room = room;
					this.room.join(this);
				} else {
					if (data.name !== PLAYER_DEFAULT_NAME && this.name !== data.name)
						this.rename(data.name);
				}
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
            case "rooms": {
                this.send({
                    payload: {
                        $case: "rooms", rooms: {
                            ids: rooms.values().map(room => room.id).toArray(),
                            players: rooms.values().map(room => room.players.size).toArray(),
                        }
                    }
                });
                break;
            }
		}
	}
}

class Client {
	ws: WebSocket;
	player: ServerPlayer | undefined;
	initTimer = setTimeout(() => this.ws.close(1008, "Forgot to send init packet"), 1000);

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

	msg(payload: ClientMessage["payload"]) {
		if (this.player) {
			this.player.msg(payload);
		} else {
			if (payload?.$case !== "init") {
				this.ws.close(1008, "Init packet must be sent first");
				return;
			}
			try {
				const { room: roomId, x, y, name } = payload.init;
				const room = getRoom(roomId);
				if (room === undefined) {
					this.ws.close(1008, "Invalid room");
					return;
				}
				const id = room.newId();
				if (id === undefined) {
					this.ws.close(1013, "Room is full");
					return;
				}
				this.player = new ServerPlayer(room, this.ws, id, x, y, name);
				if (this.initTimer) clearTimeout(this.initTimer);
			} catch (e) {
				console.error(e);
				this.ws.close(1011, "Failed to init player");
			}
		}
	}

	constructor(ws: WebSocket) {
		this.ws = ws;
		this.ws.on("message", (msg) => this.rawmsg(msg));
	}
}

export default function server() {
	const wss = new WebSocketServer({
		noServer: true,
	});

	wss.on("connection", (ws, _req) => {
		new Client(ws);
	});

	wss.on("close", () => {
		rooms.values().forEach((room) => room.destroy());
	});

	console.log("Server started");

	return wss;
}
