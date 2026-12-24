/** What was read out of the spoken words (B-178): each can be removed with one click; where it is not sure, it asks. */
import { AlarmClock, CalendarClock, Clock, Mic, UserRound, X } from "lucide-react";
import type { Kind, Reading } from "../lib/voice/spokenDates";

const ICON: Record<Kind, typeof Clock> = { day: CalendarClock, due: AlarmClock, time: CalendarClock, length: Clock, remind: Mic, with: UserRound };

export function SpokenChips({ readings, chosen, onChoose, onRemove }: { readings: Reading[]; chosen: Record<string, string>; onChoose: (id: string, token: string) => void; onRemove: (id: string) => void }) {
  if (!readings.length) return null;
  return (
    <div className="spoken-chips" role="group" aria-label="Read from what you said">
      <span className="faint">From what you said:</span>
      {readings.map((r) => {
        const Icon = ICON[r.kind];
        const picked = r.choices.length === 1 ? r.choices[0] : r.choices.find((c) => c.token === chosen[r.id]);
        return (
          <span key={r.id} className={`chip spoken-chip ${picked ? "accent" : "orange"}`}>
            <Icon aria-hidden />
            {r.choices.length === 1 ? (
              r.choices[0]!.label
            ) : (
              <>
                “{r.said}”:
                {r.choices.map((c) => (
                  <button key={c.token} type="button" className="spoken-pick" aria-pressed={c === picked} onClick={() => onChoose(r.id, c === picked ? "" : c.token)}>
                    {c.label}
                  </button>
                ))}
                {!picked && <span className="spoken-unsure">not set</span>}
              </>
            )}
            <button type="button" className="spoken-remove" aria-label={`Remove ${r.choices.length === 1 ? r.choices[0]!.label : r.said}`} onClick={() => onRemove(r.id)}>
              <X />
            </button>
          </span>
        );
      })}
    </div>
  );
}
