import { commentAnchor, commentsOf, findItems, itemText, PIN } from "../../lib/board";
import { CommentPopover, CommentsPanel, VoteBanner } from "../boardComments";
import { FindBar, Minimap } from "../boardExtras";
import { PresentLayer } from "./present/PresentLayer";
import { useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** What lies over the canvas: find, presenting, voting, comments and the minimap. */
export function BoardOverlays({ board }: { board: LoadedBoard }) {
  const {
    items, refs, setSel, commentDraft, openComment, commentsPanel, setCommentsPanel, showResolved, setShowResolved, voting, resultsOpen, setResultsOpen,
    liveView, vp, finder, setFinder, hit, setHit, showMap, presenting, screen, matches, centerOn, showMatch, saveCommentText,
    closeComment, resolveComment, deleteComment, goToComment, clearVotes, toggleVoting,
  } = board;
  const byId = new Map(items.map((i) => [i.id, i]));
  const comments = commentsOf(items);
  const openItem = openComment ? comments.find((c) => c.id === openComment) : undefined;
  const openAt = openItem ? commentAnchor(openItem, items) : null;
  const openTarget = openItem?.to_id ? byId.get(openItem.to_id) : undefined;
  const popAt = (v: typeof vp) => ({
    left: openAt ? Math.max(8, Math.min(screen.w - 296, (openAt.x + PIN + 6) * v.zoom + v.x)) : 0,
    top: openAt ? Math.max(8, Math.min(screen.h - 200, openAt.y * v.zoom + v.y)) : 0,
  });
  const pop = useFollowView<HTMLDivElement>(liveView, popAt);
  return (
    <>
      {finder !== null && presenting === null && !voting && (
        <FindBar
          query={finder}
          onQuery={(q) => {
            setFinder(q);
            setHit(0);
            const m = findItems(items, refs, q)[0];
            if (m) {
              setSel(new Set([m.id]));
              centerOn(m.x + m.w / 2, m.y + m.h / 2, Math.max(liveView.current.zoom, 0.8));
            } else if (q.trim()) setSel(new Set()); // no match: nothing stays selected
          }}
          count={matches.length}
          index={Math.min(hit, Math.max(0, matches.length - 1))}
          onStep={(d) => matches.length && showMatch((hit + d + matches.length) % matches.length)}
          onClose={() => setFinder(null)}
        />
      )}
      {presenting !== null && <PresentLayer board={board} />}
      {presenting === null && voting && (
        <VoteBanner
          items={items}
          refs={refs}
          onDone={toggleVoting}
          onClear={clearVotes}
          resultsOpen={resultsOpen}
          setResultsOpen={setResultsOpen}
          onGo={(i) => centerOn(i.x + i.w / 2, i.y + i.h / 2, Math.max(liveView.current.zoom, 0.8))}
        />
      )}
      {presenting === null && openItem && openAt && (
        <CommentPopover
          key={openItem.id}
          comment={openItem}
          target={openTarget ? itemText(openTarget, refs).trim().split("\n")[0]!.slice(0, 40) || openTarget.kind : ""}
          {...popAt(vp)}
          boxRef={pop}
          onDraft={(t) => (commentDraft.current = { id: openItem.id, text: t })}
          onSave={(t) => saveCommentText(openItem.id, t)}
          onClose={(t) => closeComment(openItem.id, t)}
          onResolve={(t, r) => resolveComment(openItem.id, t, r)}
          onDelete={() => deleteComment(openItem.id)}
        />
      )}
      {presenting === null && commentsPanel && (
        <CommentsPanel comments={comments} items={items} refs={refs} showResolved={showResolved} onShowResolved={setShowResolved} onPick={goToComment} onClose={() => setCommentsPanel(false)} />
      )}
      {presenting === null && showMap && items.length > 0 && <Minimap items={items} vp={vp} screen={screen} onCenter={(x, y) => centerOn(x, y)} follow={(paint) => liveView.follow(paint)} />}
    </>
  );
}
