import { addChatMessage, addSystemMessage } from "../chat.ts";
import { type LogColorPart } from "../log-color.ts";
import { wrap } from "../math.ts";
import { Player } from "../player.ts";
import {
	ClientMessage,
	ServerMessage,
	type ClientUpdate,
	type Placement,
	type PlayerData,
	type PlayerUpdate,
} from "../proto/messages.ts";
import { PoofSystem } from "../render/poof.ts";
import { World } from "../world.ts";
import {
	PLAYER_DEFAULT_COLOR,
	PLAYER_DEFAULT_NAME,
	SERVER_STEP_MS,
	WORLD_SIZE,
	WORLD_STEP_MS,
	type ClientPayload,
	type ServerPayload,
} from "./shared.ts";

class Client {
	ws: WebSocket | { readyState: WebSocket["CLOSED"] } = { readyState: WebSocket.CLOSED };

	rx!: number;
	tx!: number;
	private rxSum!: number;
	private txSum!: number;
	private networkAccumulator!: number;
	private worldAccumulator!: number;
	private updateAccumulator!: number;

	id!: number;
	room: string = "public";
	me = new Player();
	players: Map<number, Player> = new Map();
	poofs = new PoofSystem();

	world: World = new World(WORLD_SIZE, WORLD_SIZE);
	private lastUpdate!: Partial<PlayerData>;
	private pendingPlacements!: Placement[];

	private reconnectTimeout: ReturnType<typeof setTimeout> | undefined;

	constructor() {
		this.me.name = localStorage["creation/name"] || PLAYER_DEFAULT_NAME;
		this.reset();
		this.connect();
	}

	private reset() {
		this.rx = 0;
		this.tx = 0;
		this.rxSum = 0;
		this.txSum = 0;
		this.networkAccumulator = 0;
		this.worldAccumulator = 0;
		this.updateAccumulator = 0;

		this.id = 0;
		this.players = new Map();
		this.players.set(this.id, this.me);

		this.lastUpdate = {};
		this.pendingPlacements = [];

		if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
	}

	connect() {
		if (this.ws.readyState !== WebSocket.CLOSED) return;
		const protocol = document.location.protocol === "https:" ? "wss:" : "ws:";
		this.ws = new WebSocket(`${protocol}//${document.location.host}/ws`);
		this.ws.binaryType = "arraybuffer";
		this.ws.addEventListener("open", () => this.open());
		this.ws.addEventListener("message", (msg) => this.rawmsg(msg));
		this.ws.addEventListener("error", (error) => this.error(error));
		this.ws.addEventListener("close", (event) => this.close(event));
	}

	disconnect() {
		if (this.ws.readyState !== WebSocket.OPEN && this.ws.readyState !== WebSocket.CONNECTING)
			return;
		this.reset();
		this.ws.close();
	}

	sync(room?: string) {
		if (room) this.room = room;
		this.send({
			$case: "init",
			init: { room: this.room, x: this.me.x, y: this.me.y, name: this.me.name },
		});
	}

	private open() {
		this.sync();
	}

	private error(error: Event) {
		console.error(error);
		addSystemMessage("Failed to connect to server, see console for more info");
		addSystemMessage("Trying to reconnect in 3 seconds");
		if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
		this.reconnectTimeout = setTimeout(() => this.connect(), 3000);
	}

	private close(event: CloseEvent) {
		this.reset();
		let msg = `Closed with code ${event.code}`;
		if (event.reason) msg += `: ${event.reason}`;
		if (!event.wasClean) msg += ` (unclean)`;
		console.error(msg);
		addSystemMessage("Disconnected, see console for more info");
		addSystemMessage("Reconnect with /connect");
	}

	private send(payload: ClientPayload) {
		if (this.ws.readyState !== WebSocket.OPEN) return false;
		const buf = ClientMessage.encode({ payload }).finish();
		this.txSum += buf.byteLength;
		this.ws.send(buf);
		return true;
	}

	private rawmsg(event: MessageEvent<ArrayBuffer>) {
		try {
			const buf = new Uint8Array(event.data);
			this.rxSum += buf.byteLength;
			const { payload } = ServerMessage.decode(buf);
			if (!payload) {
				console.error("Empty message received");
				return;
			}
			this.msg(payload);
		} catch (e) {
			console.error(e);
			addSystemMessage("Failed to parse sever message, see dev console");
			return;
		}
	}

	private applyUpdate(updates: PlayerUpdate[]) {
		for (const update of updates) {
			const player = this.players.getOrInsertComputed(update.id, () =>
				update.id === this.id ? this.me : new Player(),
			);
			Object.assign(player, update);
		}
	}

	private msg(payload: ServerPayload) {
		switch (payload.$case) {
			case "init": {
				const data = payload.init;
				this.id = data.id;
				this.room = data.room;
				this.players.clear();
				if (!data.world) return;
				this.world = new World(data.world.width, data.world.height, data.world.data);
				this.applyUpdate(data.updates);
				const parts: LogColorPart[] = [
					"Joined room ",
					{ color: "white", text: this.room },
					". ",
				];
				if (this.players.size <= 1) parts.push("You are the only one online");
				else parts.push(`There are ${this.players.size} people online`);
				addSystemMessage(...parts);
				break;
			}
			case "update": {
				const data = payload.update;
				if (data.updates.length) this.applyUpdate(data.updates);
				if (data.step) void this.world.step();
				break;
			}
			case "placement": {
				const data = payload.placement;
				const player = this.players.get(data.id);
				for (const { x, y, block } of data.blocks) {
					this.world.place(x, y, block);
					player?.zaps.spawn(x, y);
					this.poofs.spawn(x, y);
				}
				break;
			}
			case "join": {
				const data = payload.join;
				const player = this.players.getOrInsertComputed(data.id, () =>
					data.id === this.id ? this.me : new Player(),
				);
				player.x = data.x;
				player.y = data.y;
				player.name = data.name;
				player.hue = data.hue;
				addSystemMessage("Welcome, ", { color: player.chatColor, text: player.name }, "!");
				break;
			}
			case "leave": {
				const data = payload.leave;
				const player = this.players.get(data.id);
				if (!player) return;
				addSystemMessage(
					"Bye bye, ",
					{ color: player.chatColor, text: player.name },
					"...",
				);
				this.players.delete(data.id);
				break;
			}
			case "chat": {
				const data = payload.chat;
				const player = this.players.get(data.id) ?? {
					chatColor: PLAYER_DEFAULT_COLOR,
					name: `<${data.id}>`,
					speak: () => {},
				};
				player.speak(data.msg);
				addChatMessage(player.name, player.chatColor, data.msg);
				break;
			}
			case "rename": {
				const data = payload.rename;
				const player = this.players.get(data.id);
				if (!player) return;
				if (player === this.me) {
					addSystemMessage("You have been renamed to ", {
						color: player.chatColor,
						text: data.name,
					});
				} else {
					addSystemMessage(
						"Renamed ",
						{ color: player.chatColor, text: player.name },
						" to ",
						{
							color: player.chatColor,
							text: data.name,
						},
					);
				}
				player.name = data.name;
				break;
			}
			case "rooms": {
				const data = payload.rooms;
				const parts: LogColorPart[] = ["Rooms: "];
				for (let i = 0; i < data.ids.length; ++i) {
					if (i !== 0) parts.push(", ");
					parts.push({ color: "white", text: `${data.ids[i]} (${data.players[i]})` });
				}
				addSystemMessage(...parts);
				break;
			}
		}
	}

	chat(msg: string) {
		this.send({ $case: "chat", chat: { msg } });
	}
	rename(name: string) {
		name = name.trim();
		if (!name) return;
		if (this.ws.readyState === WebSocket.OPEN) this.send({ $case: "rename", rename: { name } });
		else this.me.name = name;
	}
	place(x: number, y: number, block: number) {
		x = wrap(x, this.world.width);
		y = wrap(y, this.world.height);
		if (this.world.get(x, y) === block) return;
		if (this.ws.readyState === WebSocket.OPEN) {
			this.pendingPlacements.push({ x, y, block });
        } else {
            this.world.place(x, y, block);
			this.poofs.spawn(x, y);
			this.me.zaps.spawn(x, y);
		}
	}
	rooms() {
		this.send({ $case: "rooms", rooms: {} });
	}

	update(dt: number) {
		this.players.forEach((player) => player.update(dt, this.world));
		this.poofs.update(dt);
		if (this.ws.readyState !== WebSocket.OPEN) {
			this.worldAccumulator += dt;
			if (this.worldAccumulator >= WORLD_STEP_MS) {
				void this.world.step();
				this.worldAccumulator %= WORLD_STEP_MS;
			}
			return;
		}
		this.networkAccumulator += dt;
		if (this.networkAccumulator >= 1000) {
			this.networkAccumulator %= 1000;
			this.rx = this.rxSum / 1000;
			this.tx = this.txSum / 1000;
			this.rxSum = 0;
			this.txSum = 0;
		}
		this.updateAccumulator += dt;
		if (this.updateAccumulator < SERVER_STEP_MS) return;
		this.updateAccumulator %= SERVER_STEP_MS;
		const update: ClientUpdate = { blocks: [] };
		let different = false;
		if ((["lr", "ud"] as const).find((k) => this.me[k] !== this.lastUpdate[k])) {
			for (const k of ["x", "y", "xv", "yv", "lr", "ud", "psa"] as const)
				update[k] = this.me[k];
			different = true;
		}
		if (this.me.typing !== this.lastUpdate.typing) {
			update.typing = this.me.typing;
			different = true;
		}
		if (this.pendingPlacements.length > 0) {
			update.blocks = this.pendingPlacements;
			this.pendingPlacements = [];
			different = true;
		}
		if (different) {
			Object.assign(this.lastUpdate, update);
			this.send({ $case: "update", update });
		}
	}
}

export default new Client();
