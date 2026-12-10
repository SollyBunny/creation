import { logColored, renderColored, type LogColorPart } from "./log-color";
import multi from "./multi/multi";
import { MAX_CHAT_LENGTH } from "./multi/shared";
import { type Vec2 } from "./types";

const form = document.getElementById("chat-form") as HTMLFormElement;
const chat = document.getElementById("chat") as HTMLDivElement;
const input = document.getElementById("chat-input") as HTMLInputElement;
const button = document.getElementById("chat-send") as HTMLButtonElement;
const msgs = document.getElementById("chat-messages") as HTMLDivElement;

function addElement(e: Node) {
	if (msgs.children.length > 100) msgs.firstElementChild?.remove();
	msgs.appendChild(e);
	if (msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < msgs.clientHeight / 2)
		msgs.scrollTo({
			top: msgs.scrollHeight,
			behavior: "smooth",
		});
}

export function addChatMessage(author: string, color: string, msg: string) {
	const parts = [{ color, text: `${author}: ` }, msg];
	logColored(...parts);
	addElement(renderColored(...parts));
}

export function addSystemMessage(...parts: LogColorPart[]) {
	parts = [{ color: "yellow" }, ...parts];
	logColored(...parts);
	addElement(renderColored(...parts));
}

addSystemMessage("Welcome to ", { color: "pink", text: "Creation!" });
addSystemMessage("Hint: Try ", { color: "white", text: "/help" });

function eventInside(event: UIEvent, element: Node) {
	return event.target instanceof Node && element.contains(event.target);
}

function setFocus(event: Event, focus: boolean | undefined) {
	if (focus === true) {
		event.stopImmediatePropagation();
		event.preventDefault(); // prevent click unfocus
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	} else if (focus === false) {
		input.blur();
		button.blur();
		msgs.blur();
	}
}

const cmds: Map<string, { description: string; fn: (arg: string) => void }> = new Map();
function makeCmd(name: string, description: string, fn: (arg: string) => void) {
	cmds.set(name, { description, fn });
}
makeCmd("help", "List commands or show help about a specific command", (arg) => {
	arg = (arg || "").trim().toLowerCase();
	if (!arg) {
		const parts: LogColorPart[] = ["Commands: "];
		for (const cmd of cmds.keys()) {
			if (parts.length !== 1) parts.push(", ");
			parts.push({ color: "white", text: `/${cmd}` });
		}
		addSystemMessage(...parts);
		return;
	}
	const cmd = cmds.get(arg);
	if (cmd)
		addSystemMessage("Command ", { color: "white", text: `/${arg}` }, `: ${cmd.description}`);
	else addSystemMessage("Unknown command: ", { color: "white", text: `/${arg}` });
});
makeCmd("rename", "Rename your plank", (arg) => {
	localStorage["creation/name"] = arg;
	multi.rename(arg);
});
makeCmd("connect", "Connect to the server if you have disconnected", () => {
	if (multi.ws.readyState === WebSocket.CONNECTING)
		addSystemMessage("Not connecting, already connecting");
	else if (multi.ws.readyState === WebSocket.OPEN)
		addSystemMessage("Not connecting, already connected");
	else if (multi.ws.readyState === WebSocket.CLOSING)
		addSystemMessage("Not connecting, currently closing");
	else multi.connect();
});
makeCmd("disconnect", "Disconnect from the server so you can play offline", () => {
	if (multi.ws.readyState === WebSocket.CLOSING)
		addSystemMessage("Not disconnecting, already disconnecting");
	else if (multi.ws.readyState === WebSocket.CLOSED)
		addSystemMessage("Not disconnecting, already disconnected");
	else multi.disconnect();
});
makeCmd("sync", "Sync your state with the server's state", () => {
	if (multi.ws.readyState !== WebSocket.OPEN) addSystemMessage("Have to be connected to sync");
	else multi.sync();
});
makeCmd("room", "Make a room with the given name, is destroyed when empty", (arg) => {
    if (!arg) {
        cmds.get("rooms")?.fn(arg);
        return;
	};
	if (multi.ws.readyState !== WebSocket.OPEN)
		addSystemMessage("Have to be connected to change room");
	multi.sync(arg);
});
makeCmd("rooms", "List available rooms", () => {
    if (multi.ws.readyState !== WebSocket.OPEN)
        addSystemMessage("Have to be connected to list rooms");
    multi.rooms();
})

function submit(event: Event) {
	const msg = input.value.trim();
	input.value = "";
	setFocus(event, false);
	if (msg.length === 0) return;
	if (msg.startsWith("/")) {
		const words = msg.slice(1).replaceAll(/ +/g, " ").split(/ /);
		const cmd = cmds.get(words[0].toLowerCase());
		if (cmd) cmd.fn(words[1]);
		else addSystemMessage("Unknown command: ", { color: "white", text: `/${words[0]}` });
		return;
	}
	multi.chat(msg);
}

form.addEventListener("submit", (event) => {
	event.preventDefault();
	submit(event);
});

let typingTimeout: ReturnType<typeof setTimeout> | undefined;

function setTyping(typing: boolean) {
	if (typingTimeout) clearTimeout(typingTimeout);
	if (typing)
		typingTimeout = setTimeout(() => {
			multi.me.typing = false;
		}, 5000);
	multi.me.typing = typing;
}

input.value = localStorage.getItem("creation/chat") || "";
input.addEventListener("input", () => {
	setTyping(true);
	if (input.value.length > MAX_CHAT_LENGTH) input.value = input.value.slice(0, MAX_CHAT_LENGTH);
	localStorage.setItem("creation/chat", input.value);
});

input.addEventListener("focus", () => setTyping(true));
input.addEventListener("blur", () => setTyping(false));

// enter to focus or send
// t focuses but doesn't send
// escape to unfocus

window.addEventListener("keydown", (event) => {
	const key = event.key.toLowerCase();
	if (key === "t" || key === "enter") {
		if (eventInside(event, form)) {
			if (event.currentTarget === input && key !== "t") submit(event);
		} else {
			setFocus(event, true);
		}
		return;
	} else if (key === "escape") {
		setFocus(event, false);
		return;
	}
	if (eventInside(event, chat)) event.stopImmediatePropagation();
});

// If you click (not drag) on the chat box, focus the input if not already focused
// A click must start and end in the chat box and be within 10px

const pointerMap: Map<number, Vec2> = new Map();

window.addEventListener("pointerdown", (event) => {
	const focus = (() => {
		if (eventInside(event, form)) return;
		if (!eventInside(event, chat)) return false;
		pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
	})();
	setFocus(event, focus);
});

window.addEventListener("pointercancel", (event) => {
	pointerMap.delete(event.pointerId);
});

window.addEventListener("pointerup", (event) => {
	const focus = (() => {
		const start = pointerMap.get(event.pointerId);
		if (!start) return;
		pointerMap.delete(event.pointerId);
		if (eventInside(event, form)) return; // if not already focused
		if (!eventInside(event, chat)) return false; // ends in the chat box
		if (Math.hypot(start.x - event.clientX, start.y - event.clientY) > 10) return false; // within 10px
		return true;
	})();
	setFocus(event, focus);
});
