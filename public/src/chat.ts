import { MAX_CHAT_LENGTH, PLAYER_DEFAULT_COLOR } from "./multi/constants";
import multi from "./multi/multi";
import { type Vec2 } from "./types";

const form = document.getElementById("chat-form") as HTMLFormElement;
const chat = document.getElementById("chat") as HTMLDivElement;
const input = document.getElementById("chat-input") as HTMLInputElement;
const button = document.getElementById("chat-send") as HTMLButtonElement;
const msgs = document.getElementById("chat-messages") as HTMLDivElement;

export function addMsg(author: string, hue: number | undefined, msg: string) {
    if (msgs.children.length > 100)
        msgs.firstElementChild?.remove();
    const eLine = document.createElement("div");
    msgs.appendChild(eLine);
    const eAuthor = document.createElement("span");
    eLine.appendChild(eAuthor);
    eAuthor.textContent = `${author}: `;
    eAuthor.style.color = hue === undefined ? PLAYER_DEFAULT_COLOR : `hsl(${hue}, 100%, 50%)`;
    const eMsg = document.createElement("span");
    eLine.appendChild(eMsg);
    eMsg.textContent = msg;
}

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
    }
}

function submit(event: Event) {
    const msg = input.value.trim();
    if (msg.length > 0)
        multi.chat(input.value);
    setFocus(event, false);
    input.value = "";
}

form.addEventListener("submit", event => {
    event.preventDefault();
    submit(event);
});

input.addEventListener("input", () => {
    if (input.value.length > MAX_CHAT_LENGTH)
        input.value = input.value.slice(0, MAX_CHAT_LENGTH)
})

// enter to focus or send
// t focuses but doesn't send
// escape to unfocus

window.addEventListener("keydown", event => {
    const key = event.key.toLowerCase();
    if (key === "t" || key === "enter") {
        if (eventInside(event, form)) {
            if (event.currentTarget === input && key !== "t")
                submit(event);
        } else {
            setFocus(event, true);
        }
        return;
    } else if (key === "escape") {
        setFocus(event, false);
        return;
    }
    if (eventInside(event, chat))
        event.stopImmediatePropagation();
});

// If you click (not drag) on the chat box, focus the input if not already focused
// A click must start and end in the chat box and be within 10px

const pointerMap: Map<number, Vec2> = new Map();

window.addEventListener("pointerdown", event => {
    const focus = (() => {
        if (eventInside(event, form)) return;
        if (!eventInside(event, chat)) return false;
        pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
    })();
    setFocus(event, focus);
});

window.addEventListener("pointercancel", event => {
    pointerMap.delete(event.pointerId);
});

window.addEventListener("pointerup", event => {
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
