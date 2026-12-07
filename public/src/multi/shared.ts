export const PLAYER_STEP_MS = 5;
export const PLAYER_MAX_SPEED = 0.49;
export const PLAYER_DEFAULT_COLOR = "#990066";
export const MAX_CHAT_LENGTH = 128;

export type ServerPlayerData = {
	x: number;
	y: number;
	xv: number;
	yv: number;
	ud: number;
	lr: number;
	psa: number;
};

export type ServerUpdateData = Partial<ServerPlayerData> & {
	id: number;
	name?: string;
	hue?: number;
};

export enum MsgType {
	INIT,
	UPDATE,
	JOIN,
	LEAVE,
	CHAT,
}

// Messages the client sends
export interface MsgClientMap {
	[MsgType.UPDATE]: Partial<ServerPlayerData>;
	[MsgType.CHAT]: {
		msg: string;
	};
}

// Messages the client sends
export type ClientMsg = {
	[T in keyof MsgClientMap]: {
		type: T;
		data: MsgClientMap[T];
	};
}[keyof MsgClientMap];

// Messages the server sends
export interface MsgServerMap {
	[MsgType.INIT]: {
		id: number;
		world: {
			w: number;
			h: number;
			d: Uint8Array;
		};
		updates: ServerUpdateData[];
	};
	[MsgType.UPDATE]: {
		updates: ServerUpdateData[];
	};
	[MsgType.JOIN]: {
		id: number;
		name: string;
		hue: number;
	};
	[MsgType.LEAVE]: {
		id: number;
	};
	[MsgType.CHAT]: {
		id: number;
		msg: string;
	};
}

// Messages the server sends
export type ServerMsg = {
	[T in keyof MsgServerMap]: {
		type: T;
		data: MsgServerMap[T];
	};
}[keyof MsgServerMap];
