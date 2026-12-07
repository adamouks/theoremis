// Settings for research sessions, and the usage record. The limits bound what a Seminar or a
// Council session may spend; the daily caps bound every reply in every mode. The record shows
// what inference has used on this computer, with the provider's own counts kept apart from
// estimates.

import { useEffect, useMemo, useState } from "react";
import { effortLabel } from "../lib/effort";
import { usageRecorder } from "../lib/inference";
import { DEFAULT_RESEARCH, type ResearchSettings } from "../lib/research/budget";
import { isRoleId, ROLES } from "../lib/research/roles";
import { PROVIDER_LABELS, type Provider } from "../lib/types";
import { dayOf, formatTokens, groupUsage, rowsSince, totalsOf, windowName, type UsageDimension, type UsageLedger, type UsageTotals } from "../lib/usage";
import { errorMessage } from "../lib/api";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

/** The limits as typed, before they are read as numbers. */
export interface ResearchDraft {
  requests: string;
  minutes: string;
  concurrent: string;
  toolCalls: string;
  tokens: string;
  coordinationPercent: string;
  chatgptDaily: string;
  ollamaDaily: string;
  councilEscalation: boolean;
  routeLightTasks: boolean;
}

export function draftOf(r: ResearchSettings = DEFAULT_RESEARCH): ResearchDraft {
  return {
    requests: String(r.requests),
    minutes: String(r.minutes),
    concurrent: String(r.concurrent),
    toolCalls: String(r.toolCalls),
    tokens: r.tokens ? String(r.tokens) : "",
    coordinationPercent: String(r.coordinationPercent),
    chatgptDaily: r.dailyRequests.chatgpt ? String(r.dailyRequests.chatgpt) : "",
    ollamaDaily: r.dailyRequests.ollama ? String(r.dailyRequests.ollama) : "",
    councilEscalation: r.councilEscalation,
    routeLightTasks: r.routeLightTasks,
  };
}

/** The limits a draft says, or what is wrong with it. The backend checks them again. */
export function readDraft(d: ResearchDraft): ResearchSettings | string {
  const whole = (text: string, low: number, high: number, what: string, blank?: number): number | string => {
    const t = text.trim().replace(/[,_\s]/g, "");
    if (!t && blank !== undefined) return blank;
    if (!/^\d+$/.test(t)) return `${what} must be a whole number.`;
    const n = Number(t);
    return n < low || n > high ? `${what} must be between ${low.toLocaleString("en")} and ${high.toLocaleString("en")}.` : n;
  };
  const fields = {
    requests: whole(d.requests, 1, 5000, "Requests per session"),
    minutes: whole(d.minutes, 1, 1440, "Minutes per session"),
    concurrent: whole(d.concurrent, 1, 16, "Agents at once"),
    toolCalls: whole(d.toolCalls, 1, 20000, "Tool calls per session"),
    tokens: whole(d.tokens, 0, 1_000_000_000, "Tokens per session", 0),
    coordinationPercent: whole(d.coordinationPercent, 5, 60, "The Chair's and the Council's share"),
    chatgpt: whole(d.chatgptDaily, 0, 100_000, "ChatGPT requests a day", 0),
    ollama: whole(d.ollamaDaily, 0, 100_000, "Ollama requests a day", 0),
  };
  for (const v of Object.values(fields)) if (typeof v === "string") return v;
  const n = fields as Record<keyof typeof fields, number>;
  const dailyRequests: Partial<Record<Provider, number>> = {};
  if (n.chatgpt) dailyRequests.chatgpt = n.chatgpt;
  if (n.ollama) dailyRequests.ollama = n.ollama;
  return {
    requests: n.requests,
    minutes: n.minutes,
    concurrent: n.concurrent,
    toolCalls: n.toolCalls,
    tokens: n.tokens,
    coordinationPercent: n.coordinationPercent,
    dailyRequests,
    councilEscalation: d.councilEscalation,
    routeLightTasks: d.routeLightTasks,
  };
}

function NumberField({ label, value, note, placeholder, onChange }: { label: string; value: string; note?: string; placeholder?: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input inputMode="numeric" spellCheck={false} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {note && <small>{note}</small>}
    </label>
  );
}

function Toggle({ name, note, value, onChange }: { name: string; note: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="setting-row">
      <div className="setting-row__text">
        <span className="setting-row__name">{name}</span>
        <span className="setting-row__note">{note}</span>
      </div>
      <Segmented
        label={name}
        size="sm"
        value={value ? "on" : "off"}
        onChange={(v) => onChange(v === "on")}
        options={[
          { value: "off", label: "Off" },
          { value: "on", label: "On" },
        ]}
      />
    </div>
  );
}

export function ResearchSection({ draft, onChange }: { draft: ResearchDraft; onChange: (draft: ResearchDraft) => void }) {
  const set = <K extends keyof ResearchDraft>(key: K) => (value: ResearchDraft[K]) => onChange({ ...draft, [key]: value });
  return (
    <section className="settings-section">
      <h3>Seminar and Council</h3>
      <p className="settings-section__lede">
        What one session may spend. When a limit is reached, the session stops, keeps what it found and writes it up; Continue picks up from there with a fresh allowance.
      </p>
      <div className="field-grid">
        <NumberField label="Requests per session" value={draft.requests} onChange={set("requests")} />
        <NumberField label="Minutes per session" value={draft.minutes} onChange={set("minutes")} />
        <NumberField label="Agents at once" value={draft.concurrent} note="Ollama answers one at a time whatever this says." onChange={set("concurrent")} />
        <NumberField label="Tool calls per session" value={draft.toolCalls} onChange={set("toolCalls")} />
        <NumberField label="Tokens per session" value={draft.tokens} placeholder="No limit" note="Counted by the provider where it reports them, estimated where not." onChange={set("tokens")} />
        <NumberField label="Coordination share, %" value={draft.coordinationPercent} note="Of the requests, what the Chair and the Council may use." onChange={set("coordinationPercent")} />
      </div>
      <Toggle
        name="Call the Council when needed"
        note="A Seminar may convene the Council over conflicting findings or a significant result, if the budget allows."
        value={draft.councilEscalation}
        onChange={set("councilEscalation")}
      />
      <Toggle
        name="Lighter model for light tasks"
        note="Lookups, citation checks and edits may go to a smaller model of the same provider. Never to another provider."
        value={draft.routeLightTasks}
        onChange={set("routeLightTasks")}
      />
      <h4 className="settings-section__sub">Requests a day</h4>
      <p className="settings-section__lede">For every reply in every mode. Leave empty for no limit.</p>
      <div className="field-grid">
        <NumberField label="ChatGPT" value={draft.chatgptDaily} placeholder="No limit" onChange={set("chatgptDaily")} />
        <NumberField label="Ollama" value={draft.ollamaDaily} placeholder="No limit" onChange={set("ollamaDaily")} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

type Range = "today" | "week" | "all";

const MODE_NAMES: Record<string, string> = { manual: "Manual", auto: "Auto", seminar: "Seminar", council: "Council", benchmark: "Benchmark" };

function nameOf(by: UsageDimension, key: string): string {
  if (key === "—") return by === "effort" ? "Default effort" : "—";
  switch (by) {
    case "provider":
      return PROVIDER_LABELS[key as Provider] ?? key;
    case "role":
      return isRoleId(key) ? ROLES[key].name : key;
    case "mode":
      return MODE_NAMES[key] ?? key;
    case "effort":
      return effortLabel(key);
    default:
      return key;
  }
}

const counted = (t: UsageTotals) => t.inputTokens + t.outputTokens;
const estimated = (t: UsageTotals) => t.estimatedInputTokens + t.estimatedOutputTokens;

export function UsageSection() {
  const [ledger, setLedger] = useState<UsageLedger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("week");
  const [by, setBy] = useState<UsageDimension>("role");
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let live = true;
    usageRecorder.ledger().then(
      (l) => live && setLedger(l),
      (err) => live && setError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const rows = useMemo(() => {
    if (!ledger) return [];
    if (range === "all") return ledger.rows;
    const from = new Date();
    if (range === "week") from.setDate(from.getDate() - 6);
    return rowsSince(ledger.rows, dayOf(from.getTime()));
  }, [ledger, range]);
  const total = totalsOf(rows);
  const groups = groupUsage(rows, by);

  const clear = async () => {
    setConfirming(false);
    try {
      setLedger(await usageRecorder.clear());
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <section className="settings-section">
      <h3>Usage</h3>
      <p className="settings-section__lede">
        Requests Theoremis made, kept on this computer
        {ledger?.since ? ` since ${new Date(ledger.since).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}` : ""}. Counted tokens are the provider’s own figures; estimated ones come
        from the text sent and received, where the provider gave none.
      </p>
      {ledger?.allowances.map((a) => (
        <ul key={a.provider} className="usage-windows" aria-label={`${PROVIDER_LABELS[a.provider]} plan`}>
          {a.windows.map((w) => (
            <li key={w.name}>
              <span>
                {PROVIDER_LABELS[a.provider]} {windowName(w)}
              </span>
              <span className="usage-windows__bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w.usedPercent)} aria-label={`${windowName(w)} used`}>
                <span style={{ width: `${Math.min(100, Math.max(0, w.usedPercent))}%` }} />
              </span>
              <span className="usage-windows__value">
                {Math.round(w.usedPercent)}% used
                {w.resetsAt ? `, resets ${new Date(w.resetsAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ))}
      <div className="usage-controls">
        <Segmented
          label="Period"
          size="sm"
          value={range}
          onChange={setRange}
          options={[
            { value: "today", label: "Today" },
            { value: "week", label: "7 days" },
            { value: "all", label: "All" },
          ]}
        />
        <Segmented
          label="Group by"
          size="sm"
          value={by}
          onChange={setBy}
          options={[
            { value: "role", label: "Role" },
            { value: "model", label: "Model" },
            { value: "mode", label: "Mode" },
            { value: "effort", label: "Effort" },
            { value: "provider", label: "Provider" },
          ]}
        />
      </div>
      {error && <p className="dialog__error">{error}</p>}
      {ledger && !rows.length ? (
        <p className="usage-empty">No requests in this period.</p>
      ) : (
        ledger && (
          <table className="usage-table">
            <thead>
              <tr>
                <th scope="col">{by === "role" ? "Role" : by === "model" ? "Model" : by === "mode" ? "Mode" : by === "effort" ? "Effort" : "Provider"}</th>
                <th scope="col">Requests</th>
                <th scope="col">Counted</th>
                <th scope="col">Estimated</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key}>
                  <th scope="row">{nameOf(by, g.key)}</th>
                  <td>
                    {g.totals.requests}
                    {g.totals.failed > 0 && <span className="usage-table__aside">, {g.totals.failed} failed</span>}
                  </td>
                  <td>{counted(g.totals) ? formatTokens(counted(g.totals)) : "—"}</td>
                  <td>{estimated(g.totals) ? `~${formatTokens(estimated(g.totals))}` : "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">All</th>
                <td>
                  {total.requests}
                  {total.retries > 0 && <span className="usage-table__aside">, {total.retries} retried</span>}
                </td>
                <td>{counted(total) ? formatTokens(counted(total)) : "—"}</td>
                <td>{estimated(total) ? `~${formatTokens(estimated(total))}` : "—"}</td>
              </tr>
            </tfoot>
          </table>
        )
      )}
      {ledger && ledger.rows.length > 0 && (
        <div className="usage-clear">
          {confirming ? (
            <>
              <span>Clear the whole record? Today’s counts for the daily limits start again too.</span>
              <Button variant="outline" size="sm" onClick={() => setConfirming(false)}>
                Keep it
              </Button>
              <Button variant="destructive" size="sm" onClick={() => void clear()}>
                Clear it
              </Button>
            </>
          ) : (
            <button type="button" className="link-button" onClick={() => setConfirming(true)}>
              Clear the record
            </button>
          )}
        </div>
      )}
    </section>
  );
}
