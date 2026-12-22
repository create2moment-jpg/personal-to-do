import { BoardCanvas } from "../components/board/BoardCanvas";
import { BoardList } from "../components/board/BoardList";
import "../styles/board-layout.css";

/** Boards: a list of whiteboards, or one board's canvas. */
export function BoardsView({ boardId }: { boardId?: string }) {
  return boardId ? <BoardCanvas key={boardId} boardId={boardId} /> : <BoardList />;
}
