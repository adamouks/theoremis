//! What inference has used, kept on this computer in `usage.json`: totals by day, provider,
//! model, agent role, reasoning effort, collaboration mode and project, and the plan windows
//! each provider last reported. The frontend measures each request and sends the rows here;
//! this only adds them up and keeps them. Provider-reported counts and estimates are kept
//! apart, so neither is ever passed off as the other.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::settings::write_private;

/// Rows kept at most; the oldest days go first beyond it.
const MAX_ROWS: usize = 50_000;

/// Totals for one combination of day, provider, model, role, effort, mode and project.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct UsageRow {
    /// The local day, `YYYY-MM-DD`.
    pub day: String,
    pub provider: String,
    pub model: String,
    pub role: String,
    /// Empty when the model offers no choice of effort.
    pub effort: String,
    /// manual, auto, seminar or council.
    pub mode: String,
    pub project: String,
    pub requests: u64,
    pub failed: u64,
    pub cancelled: u64,
    pub retries: u64,
    /// Requests whose tokens the provider counted. Their counts are in the fields below.
    pub reported: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub cached_tokens: u64,
    /// Estimates for requests the provider didn't count, never mixed with reported counts.
    pub estimated_input_tokens: u64,
    pub estimated_output_tokens: u64,
    pub latency_ms: u64,
    /// Estimated cost in millionths of a dollar, for metered APIs only.
    pub cost_micros: u64,
}

impl UsageRow {
    fn same_key(&self, other: &UsageRow) -> bool {
        self.day == other.day
            && self.provider == other.provider
            && self.model == other.model
            && self.role == other.role
            && self.effort == other.effort
            && self.mode == other.mode
            && self.project == other.project
    }

    fn add(&mut self, other: &UsageRow) {
        self.requests += other.requests;
        self.failed += other.failed;
        self.cancelled += other.cancelled;
        self.retries += other.retries;
        self.reported += other.reported;
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.reasoning_tokens += other.reasoning_tokens;
        self.cached_tokens += other.cached_tokens;
        self.estimated_input_tokens += other.estimated_input_tokens;
        self.estimated_output_tokens += other.estimated_output_tokens;
        self.latency_ms += other.latency_ms;
        self.cost_micros += other.cost_micros;
    }
}

/// A plan window as last reported, with when it resets as a time rather than a countdown.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct AllowanceWindow {
    pub name: String,
    pub used_percent: f64,
    pub window_minutes: Option<u64>,
    /// Milliseconds since the epoch.
    pub resets_at: Option<u64>,
}

/// What a provider last reported about the plan's usage windows.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Allowance {
    pub provider: String,
    /// Milliseconds since the epoch.
    pub reported_at: u64,
    pub windows: Vec<AllowanceWindow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct UsageLedger {
    /// When the record began, or was last cleared (milliseconds since the epoch).
    pub since: Option<u64>,
    pub rows: Vec<UsageRow>,
    pub allowances: Vec<Allowance>,
}

impl UsageLedger {
    /// Adds `rows` to the totals and keeps the latest report of each provider's windows.
    pub fn record(&mut self, rows: Vec<UsageRow>, allowance: Option<Allowance>, now: u64) {
        self.since.get_or_insert(now);
        for row in rows {
            match self.rows.iter_mut().find(|r| r.same_key(&row)) {
                Some(existing) => existing.add(&row),
                None => self.rows.push(row),
            }
        }
        if self.rows.len() > MAX_ROWS {
            self.rows.sort_by(|a, b| a.day.cmp(&b.day));
            let extra = self.rows.len() - MAX_ROWS;
            self.rows.drain(..extra);
        }
        if let Some(allowance) = allowance {
            let newer = self
                .allowances
                .iter()
                .find(|a| a.provider == allowance.provider)
                .is_none_or(|a| a.reported_at <= allowance.reported_at);
            if newer {
                self.allowances.retain(|a| a.provider != allowance.provider);
                self.allowances.push(allowance);
            }
        }
    }
}

pub struct UsageStore {
    path: PathBuf,
    inner: Mutex<UsageLedger>,
}

impl UsageStore {
    /// Reads the ledger, starting afresh if it is missing or unreadable.
    pub fn load(path: PathBuf) -> Self {
        let ledger = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<UsageLedger>(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            inner: Mutex::new(ledger),
        }
    }

    pub fn ledger(&self) -> UsageLedger {
        self.inner.lock().expect("usage lock poisoned").clone()
    }

    pub fn record(&self, rows: Vec<UsageRow>, allowance: Option<Allowance>) -> AppResult<()> {
        let mut guard = self.inner.lock().expect("usage lock poisoned");
        let mut next = guard.clone();
        next.record(rows, allowance, now_ms());
        write_private(&self.path, &serde_json::to_vec(&next)?)?;
        *guard = next;
        Ok(())
    }

    pub fn clear(&self) -> AppResult<UsageLedger> {
        let mut guard = self.inner.lock().expect("usage lock poisoned");
        let next = UsageLedger {
            since: Some(now_ms()),
            ..UsageLedger::default()
        };
        write_private(&self.path, &serde_json::to_vec(&next)?)?;
        *guard = next.clone();
        Ok(next)
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(day: &str, role: &str, requests: u64, input: u64) -> UsageRow {
        UsageRow {
            day: day.into(),
            provider: "chatgpt".into(),
            model: "m".into(),
            role: role.into(),
            effort: "high".into(),
            mode: "seminar".into(),
            project: "p".into(),
            requests,
            reported: requests,
            input_tokens: input,
            ..UsageRow::default()
        }
    }

    #[test]
    fn adds_rows_with_the_same_key_and_keeps_others_apart() {
        let mut ledger = UsageLedger::default();
        ledger.record(vec![row("2026-12-07", "prover", 1, 100)], None, 5);
        ledger.record(
            vec![
                row("2026-12-07", "prover", 2, 50),
                row("2026-12-07", "skeptic", 1, 10),
            ],
            None,
            9,
        );
        assert_eq!(ledger.since, Some(5));
        assert_eq!(ledger.rows.len(), 2);
        assert_eq!(ledger.rows[0].requests, 3);
        assert_eq!(ledger.rows[0].input_tokens, 150);
        assert_eq!(ledger.rows[1].role, "skeptic");
    }

    #[test]
    fn keeps_each_providers_latest_windows() {
        let mut ledger = UsageLedger::default();
        let report = |at: u64, used: f64| Allowance {
            provider: "chatgpt".into(),
            reported_at: at,
            windows: vec![AllowanceWindow {
                name: "primary".into(),
                used_percent: used,
                window_minutes: Some(300),
                resets_at: None,
            }],
        };
        ledger.record(Vec::new(), Some(report(10, 20.0)), 10);
        ledger.record(Vec::new(), Some(report(30, 25.0)), 30);
        // An older report arriving late doesn't replace a newer one.
        ledger.record(Vec::new(), Some(report(20, 22.0)), 31);
        assert_eq!(ledger.allowances.len(), 1);
        assert_eq!(ledger.allowances[0].windows[0].used_percent, 25.0);
    }

    #[test]
    fn persists_and_clears() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("usage.json");
        let store = UsageStore::load(path.clone());
        store
            .record(vec![row("2026-12-07", "chair", 1, 7)], None)
            .unwrap();
        let again = UsageStore::load(path.clone());
        assert_eq!(again.ledger().rows, vec![row("2026-12-07", "chair", 1, 7)]);
        let cleared = again.clear().unwrap();
        assert!(cleared.rows.is_empty());
        assert!(cleared.since.is_some());
        assert!(UsageStore::load(path).ledger().rows.is_empty());
    }

    #[test]
    fn starts_afresh_from_an_unreadable_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("usage.json");
        std::fs::write(&path, b"{ not json").unwrap();
        assert_eq!(UsageStore::load(path).ledger(), UsageLedger::default());
    }
}
