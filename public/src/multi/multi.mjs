import { Player } from "../player.mjs";
import { TYPES } from "./constants.mjs";

const protocol = document.location.protocol === "https:" ? "wss:" : "ws:";

const multi = {
    id: 0,
    psa: 0,
    me: new Player(),
    players: {}
};
export default multi;

multi.connect = () => {
    multi.ws = new WebSocket(
        `${protocol}//${document.location.host}/`
    );
    multi.ws.onopen = onopen;
    multi.ws.onmessage = onmessage;
    multi.ws.onerror = error => onclose({ error });
    multi.ws.onclose = onclose;
}

multi.update = () => {
    if (!multi.ws || multi.ws.readyState !== WebSocket.OPEN)
        return false;
    send(TYPES.UPDATE, {
        x: multi.me.x,
        y: multi.me.y,
        xv: multi.me.xv,
        yv: multi.me.yv,
        lr: multi.me.lr,
        ud: multi.me.ud,
    });
};

function send(type, data) {
    if (!multi.ws || multi.ws.readyState !== WebSocket.OPEN)
        return false;
    multi.ws.send(JSON.stringify([type, data]));
}

function onopen() {
    console.log("Connected");
}

function onclose({ error, code, reason, wasClean }) {
    if (error) {
        console.error(error)
    } else {
        console.log(code, reason, wasClean)
    }
    console.log("Disconnected, reconnecting in 5s");
    window.setTimeout(multi.connect, 5000);
}

function applyUpdate(players) {
    for (const [id, playerData] of Object.entries(players)) {
        multi.players[id] ??= id == multi.id ? multi.me : new Player();
        for (const [key, value] of Object.entries(playerData))
            multi.players[id][key] = value;
    }
}

function onmessage(event) {
    let type, data;
    try {
        [type, data] = JSON.parse(event.data);
    } catch (e) {
        console.error(e);
        return;
    }
    if (type === TYPES.INIT) {
        multi.id = data.id;
        multi.psa = data.psa;
        multi.players = {};
        applyUpdate(data.players);
    } else if (type === TYPES.UPDATE) {
        multi.psa = data.psa;
        applyUpdate(data.players);
    }
}
