export type ServerPlayerData = {
    x: number,
    y: number,
    xv: number,
    yv: number,
    ud: number,
    lr: number,
    psa: number,
};

export type ServerUpdateData = Partial<ServerPlayerData> & { id: number, name?: string, hue?: number }
