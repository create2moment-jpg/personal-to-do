import { ScratchEditor } from "../components/scratch/ScratchEditor";

export function ScratchView() {
  return (
    <div className="page wide scratch-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Scratchpad</h1>
          <div className="page-sub">Drafts and copied commands. Saved as you type, and still here after you close the page or shut the computer down.</div>
        </div>
      </header>
      <ScratchEditor mode="page" />
    </div>
  );
}
