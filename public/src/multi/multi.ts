import { addMsg } from "../chat.ts";
import { Player } from "../player.ts";
import { PLAYER_DEFAULT_COLOR, TYPES } from "./constants.ts";
import { type ServerUpdateData, type ServerPlayerData } from "./types.ts";

const protocol = document.location.protocol === "https:" ? "wss:" : "ws:";

const lastUpdate: Partial<ServerPlayerData> = {};

function send(type: number, data: Record<string, unknown>) {
    if (!multi.ws || multi.ws.readyState !== WebSocket.OPEN)
        return false;
    multi.ws.send(JSON.stringify([type, data]));
}

function onopen() {
    console.log("Connected");
}

function onclose(event: { error: Event } | CloseEvent) {
    if ("error" in event) {
        console.error(event.error)
    } else {
        console.log(event.code, event.reason, event.wasClean)
    }
    multi.players.clear();
    multi.players.set(multi.id, multi.me);
    console.log("Disconnected, reconnecting in 5s");
    window.setTimeout(multi.connect, 5000);
}

function applyUpdate(updates: ServerUpdateData[]) {
    for (const update of updates) {
        const player = multi.players.getOrInsertComputed(update.id, () => update.id === multi.id ? multi.me : new Player());
        Object.assign(player, update);
    }
}

function onmessage(event: MessageEvent<any>) {
    let type, data;
    try {
        [type, data] = JSON.parse(event.data);
    } catch (e) {
        console.error(e);
        return;
    }
    console.log(data)
    if (type === TYPES.INIT) {
        multi.id = data.id;
        multi.players.clear();
        applyUpdate(data.updates);
    } else if (type === TYPES.UPDATE) {
        applyUpdate(data.updates);
    } else if (type === TYPES.JOIN) {
        const player = multi.players.getOrInsertComputed(data.id, () => data.id === multi.id ? multi.me : new Player());
        player.name = data.name;
        player.hue = data.hue;
    } else if (type === TYPES.LEAVE) {
        multi.players.delete(data.id);
    } else if (type === TYPES.CHAT) {
        const player = multi.players.get(data.id) ?? { hue: undefined, name: `<${(data.id)}>` };
        addMsg(player.name, player.hue, data.msg);
    }
}

const multi = {
    ws: undefined as (WebSocket | undefined),
    id: 0,
    me: new Player(),
    players: new Map() as Map<number, Player>,
    connect: () => {
        multi.ws = new WebSocket(
            `${protocol}//${document.location.host}/ws`
        );
        multi.ws.onopen = onopen;
        multi.ws.onmessage = onmessage;
        multi.ws.onerror = error => onclose({ error });
        multi.ws.onclose = onclose;
    },
    update: () => {
        if (!multi.ws || multi.ws.readyState !== WebSocket.OPEN)
            return false;
        const update: Partial<ServerPlayerData> = {};
        let different = false;
        function prop(key: keyof ServerPlayerData) {
            if (multi.me[key] !== lastUpdate[key])
                different = true;
            update[key] = lastUpdate[key] = multi.me[key];
        }
        prop("x");
        prop("y");
        prop("xv");
        prop("yv");
        prop("lr");
        prop("ud");
        if (!different)
            return;
        prop("psa");
        send(TYPES.UPDATE, update);
    },
    chat: (msg: string) => {
        addMsg(multi.me.name, multi.me.hue, msg);
        if (!multi.ws || multi.ws.readyState !== WebSocket.OPEN)
            return;
        send(TYPES.CHAT, { msg });
    }
};

multi.players.set(multi.id, multi.me);

export default multi;
