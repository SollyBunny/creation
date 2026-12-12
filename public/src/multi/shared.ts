import { type ClientMessage, type ServerMessage } from "../proto/messages.ts";

export const PLAYER_STEP_MS = 5;
export const WORLD_STEP_MS = 250;
export const SERVER_STEP_MS = 10;
export const PLAYER_MAX_SPEED = 0.49;
export const PLAYER_DEFAULT_COLOR = "#990066";
export const PLAYER_DEFAULT_NAME = "Lonely Plank";
export const MAX_NAME_LENGTH = 32;
export const MAX_CHAT_LENGTH = 128;
export const WORLD_SIZE = 512;

export type ClientPayload = Exclude<ClientMessage["payload"], undefined>;
export type ServerPayload = Exclude<ServerMessage["payload"], undefined>;
