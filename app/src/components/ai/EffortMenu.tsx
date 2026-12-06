// How hard the model thinks, chosen in the composer from the efforts the model offers, each with
// what it costs.

import { effortLabel, effortNote } from "../../lib/effort";
import type { Effort } from "../../lib/types";
import { Check, ChevronDown, Gauge } from "../Icons";
import { useMenu } from "../useMenu";

export function EffortMenu({ efforts, value, onChange }: { efforts: Effort[]; value: string | undefined; onChange: (id: string) => void }) {
  const { open, setOpen, ref } = useMenu();
  if (efforts.length < 2 || !value) return null;
  const current = efforts.find((e) => e.id === value) ?? efforts[0];
  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={`composer-select${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Effort: ${effortLabel(current.id)}`}
        title={`Effort: ${effortLabel(current.id)}. ${effortNote(current)}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Gauge />
        <span>{effortLabel(current.id)}</span>
        <ChevronDown size={10} />
      </button>
      {open && (
        <div className="menu menu--up menu--right composer-menu" role="menu">
          <div className="menu__label">How hard it thinks</div>
          {efforts.map((effort) => {
            const active = effort.id === current.id;
            return (
              <button
                key={effort.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`menu__item menu__item--described${active ? " is-active" : ""}`}
                onClick={() => {
                  onChange(effort.id);
                  setOpen(false);
                }}
              >
                <span className="menu__check">{active && <Check />}</span>
                <span className="menu__text">
                  <span className="menu__name">{effortLabel(effort.id)}</span>
                  <span className="menu__note">{effortNote(effort)}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
