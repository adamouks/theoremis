// How hard the model thinks, chosen in the composer from the efforts the model offers, each with
// what it costs.

import { effortLabel, effortNote } from "../../lib/effort";
import type { Effort } from "../../lib/types";
import { ChevronDown, Gauge } from "../Icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, MenuText } from "../ui/dropdown-menu";

export function EffortMenu({ efforts, value, onChange }: { efforts: Effort[]; value: string | undefined; onChange: (id: string) => void }) {
  if (efforts.length < 2 || !value) return null;
  const current = efforts.find((e) => e.id === value) ?? efforts[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="composer-select" aria-label={`Effort: ${effortLabel(current.id)}`}>
          <Gauge />
          <span>{effortLabel(current.id)}</span>
          <ChevronDown size={10} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="composer-menu">
        <DropdownMenuLabel>How hard it thinks</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current.id} onValueChange={onChange}>
          {efforts.map((effort) => (
            <DropdownMenuRadioItem key={effort.id} value={effort.id}>
              <MenuText name={effortLabel(effort.id)} note={effortNote(effort)} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
