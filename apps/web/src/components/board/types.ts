import type { BoardMeta } from "../../lib/board";
import type { WithGestures } from "./useBoardGestures";

/** Everything a board's screen knows and can do, as the hooks in this folder put it together. */
export type Board = WithGestures;
/** The same, once the board has been read. */
export type LoadedBoard = Board & { meta: BoardMeta };
