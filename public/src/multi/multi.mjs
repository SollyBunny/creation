const protocol = document.location.protocol === "https:" ? "wss:" : "ws:";

const multi = {};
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

function send(type, data) {
    if (!multi.ws || multi.ws.state !== WebSocket.OPEN)
        return false;
    multi.ws.send(JSON.stringify(type, data));
    return true;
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

function onmessage(event) {
    let type, data;
    try {
        [type, data] = JSON.parse(event.data);
    } catch (e) {
        console.error(e);
        return;
    }
    console.log(type, data);
}
