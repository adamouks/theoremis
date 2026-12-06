import { openUrl } from "@tauri-apps/plugin-opener";
import { CHATGPT_USAGE_URL, PROVIDER_LABELS, type ModelRef, type Provider, type ProviderStatus } from "../lib/types";
import { ArrowUpRight, Check, ChevronDown, OllamaMark, OpenAILogo } from "./Icons";
import { useMenu } from "./useMenu";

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

export function ModelPicker({ providers, loading, selected, onSelect, onRefresh, onOpenSettings }: Props) {
  const { open, setOpen, ref: root } = useMenu();
  const selectedName = selected
    ? providers
        .flatMap((p) => p.models)
        .find((m) => m.provider === selected.provider && m.id === selected.model)?.name ?? selected.model
    : null;

  return (
    <div className="model-picker" ref={root}>
      <button
        type="button"
        className="model-pill"
        title={selected ? `${selectedName}, from ${PROVIDER_LABELS[selected.provider]}. Choose another model.` : "Choose the collaborator’s model"}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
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

      {open && (
        <div className="menu menu--right model-menu" role="listbox">
          {providers.map((status) => (
            <section key={status.provider} className="model-menu__group">
              <div className="model-menu__head">
                <ProviderMark provider={status.provider} size={12} />
                <span>{PROVIDER_LABELS[status.provider]}</span>
                <span className={`model-menu__state${status.available ? " is-on" : ""}`}>
                  <span className={`dot${status.available ? " dot--on" : ""}`} />
                  {status.available ? "Connected" : "Not connected"}
                </span>
              </div>
              {status.models.map((model) => {
                const active = selected?.provider === model.provider && selected.model === model.id;
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`menu__item${active ? " is-active" : ""}`}
                    onClick={() => {
                      onSelect({ provider: model.provider, model: model.id });
                      setOpen(false);
                    }}
                  >
                    <span className="menu__check">{active && <Check />}</span>
                    <span className="model-menu__id" title={model.id}>
                      {model.name ?? model.id}
                    </span>
                    {model.detail && <span className="menu__hint">{model.detail}</span>}
                  </button>
                );
              })}
              {status.message && <p className="model-menu__note">{status.message}</p>}
              {status.provider === "chatgpt" && (
                <div className="model-menu__connect">
                  {status.available ? (
                    <button type="button" className="link-button" onClick={() => void openUrl(CHATGPT_USAGE_URL)}>
                      Manage usage
                      <ArrowUpRight size={9} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button chatgpt-button button--small"
                      onClick={() => {
                        setOpen(false);
                        onOpenSettings();
                      }}
                    >
                      <OpenAILogo size={12} />
                      Sign in with ChatGPT
                    </button>
                  )}
                </div>
              )}
            </section>
          ))}
          <div className="menu__divider" />
          <div className="model-menu__foot">
            <button type="button" className="text-button" onClick={onRefresh} disabled={loading}>
              {loading ? "Checking…" : "Check again"}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
            >
              Settings
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
