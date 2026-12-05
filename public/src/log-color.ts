export type LogColorPart = {
    text?: string,
    color: string,
} | string;

export function logColored(...parts: LogColorPart[]) {
    let msg = "";
    let styles = [];
    let defaultColor = "unset";
    let currentColor = defaultColor;
    for (const part of parts) {
        const text = typeof part === "string" ? part : part.text;
        const color = typeof part === "string" ? defaultColor : part.color;
        if (text === undefined) {
            if (currentColor === defaultColor)
                currentColor = color;
            defaultColor = color;
        }
        if (color !== currentColor) {
            msg += "%c";
            styles.push(`color: ${color}`);
            currentColor = color;
        }
        if (text)
            msg += text;
    }
    console.log(msg, ...styles);
}

export function renderColored(...parts: LogColorPart[]) {
    const out = document.createElement("div");
    let defaultColor = undefined;
    for (const part of parts) {
        const span = document.createElement("span");
        out.appendChild(span);
        if (typeof part === "string") {
            span.textContent = part;
            if (defaultColor)
                span.style.color = defaultColor;
        } else {
            if (part.text) {
                span.textContent = part.text;
                span.style.color = part.color;
            } else {
                defaultColor = part.color;
            }
        }
    }
    return out;
}
