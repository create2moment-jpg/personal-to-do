/** Speaking (B-178): what happens with the words, and whether the app's microphone shows. Kept in this browser. */
import { setMisc, useMiscPrefs } from "../../lib/miscPrefs";
import { Row, Switch } from "../../components/settings/controls";

export function VoiceRows() {
  const m = useMiscPrefs();
  return (
    <>
      <Row id="speaking-after" help="Undo takes inserted words back. They are shown first anyway when you went somewhere else while speaking.">
        <select className="sx-select" aria-label="After speaking" value={m.voiceShowFirst ? "show" : "insert"} onChange={(e) => setMisc({ voiceShowFirst: e.target.value === "show" })}>
          <option value="insert">Insert at once</option>
          <option value="show">Show me first</option>
        </select>
      </Row>
      <Row id="speaking-button" className="switch-row" help="In the gadget dock and the phone's bar. The keys work without it.">
        {(l) => <Switch checked={m.voiceButton} labelledBy={l} onChange={(voiceButton) => setMisc({ voiceButton })} />}
      </Row>
    </>
  );
}
