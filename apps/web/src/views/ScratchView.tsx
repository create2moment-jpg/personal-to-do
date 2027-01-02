import { ScratchEditor } from "../components/scratch/ScratchEditor";

export function ScratchView() {
  return (
    <div className="page wide scratch-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Scratchpad</h1>
          <div className="page-sub">Saved as you type.</div>
        </div>
      </header>
      <ScratchEditor mode="page" />
    </div>
  );
}
