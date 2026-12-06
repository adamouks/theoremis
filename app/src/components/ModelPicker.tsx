import { Fragment, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CHATGPT_USAGE_URL, PROVIDER_LABELS, type ModelRef, type Provider, type ProviderStatus } from "../lib/types";
import { ArrowUpRight, ChevronDown, OllamaMark, OpenAILogo } from "./Icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tip } from "./ui/tooltip";

export function ProviderMark({ provider, size = 13 }: { provider: Provider; size?: number }) {
  return provider === "ollama" ? <OllamaMark size={size} /> : <OpenAILogo size={size} />;
}

interface Props {
  providers: ProviderStatus[];
  loading: boolean;
  selected: ModelRef | null;
  onSelect: (model: ModelRef) => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
}

/** The collaborator's model, chosen from what each provider has, with whether it is connected. */
export function ModelPicker({ providers, loading, selected, onSelect, onRefresh, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const selectedName = selected
    ? providers
        .flatMap((p) => p.models)
        .find((m) => m.provider === selected.provider && m.id === selected.model)?.name ?? selected.model
    : null;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tip content={selected ? `${selectedName}, from ${PROVIDER_LABELS[selected.provider]}` : "Choose the collaborator’s model"}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="model-pill" aria-label={selected ? `Model: ${selectedName}` : "Choose a model"}>
            {selected ? (
              <>
                <ProviderMark provider={selected.provider} />
                <span className="model-pill__model">{selectedName}</span>
              </>
            ) : (
              <span className="model-pill__model">{loading ? "Connecting…" : "Choose a model"}</span>
            )}
            <ChevronDown size={10} />
          </button>
        </DropdownMenuTrigger>
      </Tip>

      <DropdownMenuContent align="end" className="model-menu">
        {providers.map((status, i) => (
          <Fragment key={status.provider}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="model-menu__head">
              <ProviderMark provider={status.provider} size={12} />
              <span>{PROVIDER_LABELS[status.provider]}</span>
              <span className={`model-menu__state${status.available ? " is-on" : ""}`}>
                <span className={`dot${status.available ? " dot--on" : ""}`} />
                {status.available ? "Connected" : "Not connected"}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={selected?.provider === status.provider ? selected.model : ""}
              onValueChange={(id) => onSelect({ provider: status.provider, model: id })}
            >
              {status.models.map((model) => (
                <DropdownMenuRadioItem key={model.id} value={model.id}>
                  <span className="model-menu__id" title={model.name ? model.id : undefined}>
                    {model.name ?? model.id}
                  </span>
                  {model.detail && <DropdownMenuHint>{model.detail}</DropdownMenuHint>}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {status.message && <p className="model-menu__note">{status.message}</p>}
            {status.provider === "chatgpt" &&
              (status.available ? (
                <DropdownMenuItem inset onSelect={() => void openUrl(CHATGPT_USAGE_URL)}>
                  Manage usage
                  <ArrowUpRight size={9} />
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={onOpenSettings}>
                  <OpenAILogo size={12} />
                  Sign in with ChatGPT…
                </DropdownMenuItem>
              ))}
          </Fragment>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={loading}
          onSelect={(e) => {
            // Stays open, to show what the check found.
            e.preventDefault();
            onRefresh();
          }}
        >
          {loading ? "Checking…" : "Check again"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenSettings}>Settings…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
