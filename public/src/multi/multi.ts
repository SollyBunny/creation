import { addChatMessage, addSystemMessage } from "../chat.ts";
import { placeBlock } from "../index.ts";
import { Player } from "../player.ts";
import {
	ClientMessage,
	PlayerUpdate,
	ServerMessage,
	type ClientUpdate,
	type Placement,
	type PlayerData,
} from "../proto/messages.ts";
import { World } from "../world.ts";
import { PLAYER_DEFAULT_COLOR, SERVER_STEP_MS, WORLD_STEP_MS } from "./shared.ts";

const protocol = document.location.protocol === "https:" ? "wss:" : "ws:";

const lastUpdate: Partial<PlayerData> = {};
const pendingPlacements: Placement[] = [];
// Used when offline
let worldStepAccumulator = 0;

let rxSum = 0;
let txSum = 0;
let networkAccumulator = 0;

function send(payload: ClientMessage["payload"]) {
	if (!multi.connected()) return false;
	const buf = ClientMessage.encode({ payload }).finish();
	txSum += buf.byteLength;
	multi.ws!.send(buf);
	return true;
}

function onopen() {
	pendingPlacements.length = 0;
	console.log("Connected");
}

function onclose(event: { error: Event } | CloseEvent) {
	if ("error" in event) console.error("WS Disconnected: ", event.error);
	else
		console.error(
			"WS Disconnected: ",
			...[event.code, event.reason, event.wasClean && "(unclean)"].filter((i) => i),
		);
	multi.players.clear();
	multi.players.set(multi.id, multi.me);
	addSystemMessage("Disconnected, see dev console");
	addSystemMessage("Reconnecting in 5 seconds");
	window.setTimeout(multi.connect, 5000);
}

function applyUpdate(updates: PlayerUpdate[]) {
	for (const update of updates) {
		const player = multi.players.getOrInsertComputed(update.id, () =>
			update.id === multi.id ? multi.me : new Player(),
		);
		Object.assign(player, update);
	}
}

function onmessage({ payload }: ServerMessage) {
	switch (payload?.$case) {
		case "init": {
			const data = payload.init;
			if (!data.world) return;
			multi.id = data.id;
			multi.players.clear();
			multi.world = new World(data.world.w, data.world.h, data.world.d);
			applyUpdate(data.updates);
			if (multi.players.size <= 1) addSystemMessage(`You are the only one online`);
			else addSystemMessage(`There are ${multi.players.size} people online`);
			break;
		}
		case "update": {
			const data = payload.update;
			if (data.updates.length) applyUpdate(data.updates);
			if (data.step) {
				worldStepAccumulator = 0;
				multi.world.step();
			}
			break;
		}
        case "placement": {
            const data = payload.placement;
			const player = multi.players.get(data.id);
			for (const placement of data.blocks)
                placeBlock(player, placement.x, placement.y, placement.block);
            break;
		}
		case "join": {
			const data = payload.join;
			const player = multi.players.getOrInsertComputed(data.id, () =>
				data.id === multi.id ? multi.me : new Player(),
			);
			player.name = data.name;
			player.hue = data.hue;
			addSystemMessage("Welcome, ", { color: player.chatColor, text: player.name }, "!");
			break;
		}
		case "leave": {
			const data = payload.leave;
			const player = multi.players.get(data.id);
			if (!player) return;
			addSystemMessage("Bye bye, ", { color: player.chatColor, text: player.name }, "...");
			multi.players.delete(data.id);
			break;
		}
		case "chat": {
			const data = payload.chat;
			const player = multi.players.get(data.id) ?? {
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
			const player = multi.players.get(data.id);
			if (!player) return;
			if (player === multi.me) {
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
	}
}

function onrawmessage(event: MessageEvent<ArrayBuffer>) {
	try {
		const buf = new Uint8Array(event.data);
		rxSum += buf.byteLength;
		onmessage(ServerMessage.decode(buf));
	} catch (e) {
		console.error(e);
		addSystemMessage("Failed to parse sever message, see dev console");
		return;
	}
}

let stepAccumulator = 0;

const multi = {
	ws: undefined as WebSocket | undefined,
	rx: 0,
	tx: 0,
	id: 0,
	me: new Player(),
	world: new World(1024, 1024),
	players: new Map() as Map<number, Player>,
	connected: () => multi.ws?.readyState === WebSocket.OPEN,
	connect: () => {
		multi.ws = new WebSocket(`${protocol}//${document.location.host}/ws`);
		multi.ws.binaryType = "arraybuffer";
		multi.ws.onopen = onopen;
		multi.ws.onmessage = onrawmessage;
		multi.ws.onerror = (error) => onclose({ error });
		multi.ws.onclose = onclose;
	},
	place: (x: number, y: number, block: number) => {
		if (multi.connected()) pendingPlacements.push({ x, y, block });
		else placeBlock(multi.me, x, y, block);
	},
	update: (dt: number) => {
		if (!multi.connected()) {
			worldStepAccumulator += dt;
			if (worldStepAccumulator >= WORLD_STEP_MS) {
				multi.world.step();
				worldStepAccumulator %= WORLD_STEP_MS;
			}
			return;
		}
		networkAccumulator += dt;
		if (networkAccumulator >= 1000) {
			networkAccumulator %= 1000;
			multi.rx = rxSum / 1000;
			multi.tx = txSum / 1000;
			rxSum = 0;
			txSum = 0;
		}
		stepAccumulator += dt;
		if (stepAccumulator < SERVER_STEP_MS) return;
		stepAccumulator %= SERVER_STEP_MS;
		const update: ClientUpdate = { blocks: [] };
		let different = false;
		if ((["lr", "ud"] as const).find((k) => multi.me[k] !== lastUpdate[k])) {
			for (const k of ["x", "y", "xv", "yv", "lr", "ud", "psa"] as const)
				update[k] = multi.me[k];
			different = true;
		}
		if (multi.me.typing !== lastUpdate.typing) {
			update.typing = multi.me.typing;
			different = true;
		}
		if (pendingPlacements.length > 0) {
			update.blocks = pendingPlacements;
			different = true;
		}
		if (different) {
			Object.assign(lastUpdate, update);
			send({ $case: "update", update });
		}
		pendingPlacements.length = 0;
	},
	chat: (msg: string) => {
		send({ $case: "chat", chat: { msg } });
	},
	rename: (name: string) => {
		send({ $case: "rename", rename: { name } });
	},
};

multi.players.set(multi.id, multi.me);

export default multi;
