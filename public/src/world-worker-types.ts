import { type Vec2 } from "./types.ts";

export type WorldWorkerReq = {
    $case: "new",
    id: number,
    width: number,
    height: number,
    data: Uint8Array | undefined
} | {
    $case: "step",
    id: number,
    blocks: (Vec2 & { block: number })[]
} | {
    $case: "delete",
    id: number
};

export interface WorldWorkerRes {
    id: number,
    data: Uint8Array
}
