/** A new review or development dialogue (B-180). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { closeNewDialogue, dialogueArg, KIND_NAME, type DialogueKind, type NewDialogue, useNewDialogue } from "../../lib/dialogues";
import { errorText } from "../../lib/errors";
import { randomId } from "../../lib/noteSaver";
import { useUi } from "../../lib/ui-store";
import { isoDay } from "../../lib/util";
import { isPlausibleDate } from "../DateField";
import { Dialog } from "../primitives";
import "../../styles/dialogues.css";

export function NewDialogueDialog() {
  const preset = useNewDialogue();
  return (
    <Dialog open={preset !== null} onClose={closeNewDialogue} label="New review or dialogue" width={460}>
      {preset && <Form preset={preset} />}
    </Dialog>
  );
}

function Form({ preset }: { preset: NewDialogue }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: people = [] } = useQuery({ queryKey: ["people"], queryFn: api.people });
  const { data: reviews = [] } = useQuery({ queryKey: ["reviews", "all"], queryFn: api.reviews });
  const [kind, setKind] = useState<DialogueKind>("development");
  const [title, setTitle] = useState(preset.title ?? "");
  const [day, setDay] = useState(preset.day ?? isoDay());
  const [person, setPerson] = useState(preset.person_id ?? "");
  const [review, setReview] = useState("");
  const [id] = useState(randomId); // sent twice, it is one occasion
  const busy = useRef(false);

  const make = async () => {
    if (busy.current || !isPlausibleDate(day)) return;
    busy.current = true;
    try {
      const made = await api.createDialogue({ id, title: title.trim() || KIND_NAME[kind], kind, day, person_id: person || null, review_id: review || null });
      void qc.invalidateQueries({ queryKey: ["dialogues"] });
      closeNewDialogue();
      ui.navigate("reviews", dialogueArg(made.id));
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };

  return (
    <form
      className="dlg-new"
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <h3>New review or dialogue</h3>
      <label>
        Kind
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value as DialogueKind)}>
          {Object.entries(KIND_NAME).map(([k, name]) => (
            <option key={k} value={k}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input className="input" autoFocus maxLength={200} value={title} placeholder={KIND_NAME[kind]} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Date
        <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </label>
      <label>
        With
        <select className="select" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Nobody chosen</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {reviews.length > 0 && (
        <label>
          Start from a review
          <select className="select" value={review} onChange={(e) => setReview(e.target.value)}>
            <option value="">None</option>
            {reviews.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="dlg-new-foot">
        <button type="button" className="btn ghost" onClick={closeNewDialogue}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!isPlausibleDate(day)}>
          Create
        </button>
      </div>
    </form>
  );
}
