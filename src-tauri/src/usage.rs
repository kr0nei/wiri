use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::settings::Provider;

pub const USAGE_FILE: &str = "usage.json";
pub const USAGE_VERSION: u32 = 1;

/// Provider bucket shown in Settings → Token usage. OpenCode is tracked separately from the
/// direct API providers because Wiri can use either engine for the same configured provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Hash)]
#[serde(rename_all = "snake_case")]
pub enum UsageProvider {
    Openai,
    Anthropic,
    OpenaiCompatible,
    Opencode,
}

impl UsageProvider {
    pub const ALL: [UsageProvider; 4] = [
        UsageProvider::Openai,
        UsageProvider::Anthropic,
        UsageProvider::OpenaiCompatible,
        UsageProvider::Opencode,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            UsageProvider::Openai => "openai",
            UsageProvider::Anthropic => "anthropic",
            UsageProvider::OpenaiCompatible => "openai_compatible",
            UsageProvider::Opencode => "opencode",
        }
    }

    pub fn from_api(provider: Provider) -> Self {
        match provider {
            Provider::Openai => UsageProvider::Openai,
            Provider::Anthropic => UsageProvider::Anthropic,
            Provider::OpenaiCompatible => UsageProvider::OpenaiCompatible,
        }
    }
}

/// Tokens reported by a provider for a single answer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
}

impl TokenUsage {
    pub fn new(input_tokens: u64, output_tokens: u64) -> Self {
        Self {
            input_tokens,
            output_tokens,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageCounters {
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

impl UsageCounters {
    pub fn total_tokens(&self) -> u64 {
        self.input_tokens.saturating_add(self.output_tokens)
    }

    /// Counts one completed request and adds any token counts the provider reported.
    fn record(&mut self, usage: TokenUsage) {
        self.requests = self.requests.saturating_add(1);
        self.input_tokens = self.input_tokens.saturating_add(usage.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(usage.output_tokens);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct UsageFile {
    version: u32,
    providers: HashMap<String, UsageCounters>,
    last_updated_at: Option<u64>,
}

impl Default for UsageFile {
    fn default() -> Self {
        Self {
            version: USAGE_VERSION,
            providers: HashMap::new(),
            last_updated_at: None,
        }
    }
}

/// Per-provider usage row sent to Settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsage {
    pub provider: UsageProvider,
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
}

/// Totals across all providers plus a stable per-provider breakdown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub providers: Vec<ProviderUsage>,
    pub last_updated_at: Option<u64>,
}

/// Local token-usage counters mirrored to `usage.json` in the app data directory.
#[derive(Debug)]
pub struct UsageStore {
    path: Option<PathBuf>,
    providers: HashMap<String, UsageCounters>,
    last_updated_at: Option<u64>,
}

impl UsageStore {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            providers: HashMap::new(),
            last_updated_at: None,
        }
    }

    pub fn load(app: &AppHandle) -> Self {
        let path = match app.path().app_data_dir() {
            Ok(dir) => dir.join(USAGE_FILE),
            Err(err) => {
                eprintln!("[wiri] Couldn't locate Wiri's usage folder: {err}");
                return Self::in_memory();
            }
        };
        Self::load_from_path(path)
    }

    fn load_from_path(path: PathBuf) -> Self {
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Self {
                    path: Some(path),
                    providers: HashMap::new(),
                    last_updated_at: None,
                };
            }
            Err(err) => {
                eprintln!(
                    "[wiri] Couldn't read token usage at {}: {err}",
                    path.display()
                );
                return Self {
                    path: Some(path),
                    providers: HashMap::new(),
                    last_updated_at: None,
                };
            }
        };

        match serde_json::from_str::<UsageFile>(&text) {
            Ok(file) => Self {
                path: Some(path),
                providers: file.providers,
                last_updated_at: file.last_updated_at,
            },
            Err(err) => {
                eprintln!(
                    "[wiri] Token usage at {} is invalid ({err}); starting from zero.",
                    path.display()
                );
                Self {
                    path: Some(path),
                    providers: HashMap::new(),
                    last_updated_at: None,
                }
            }
        }
    }

    /// Records one completed non-cancelled answer. Token counts may be zero when an
    /// OpenAI-compatible server doesn't report usage metadata.
    pub fn record(&mut self, provider: UsageProvider, usage: TokenUsage) -> Result<(), String> {
        self.providers
            .entry(provider.as_str().to_string())
            .or_default()
            .record(usage);
        self.last_updated_at = Some(now_ms());
        self.persist()
    }

    pub fn summary(&self) -> UsageSummary {
        let mut requests = 0u64;
        let mut input_tokens = 0u64;
        let mut output_tokens = 0u64;
        let mut providers = Vec::with_capacity(UsageProvider::ALL.len());

        for provider in UsageProvider::ALL {
            let Some(counters) = self.providers.get(provider.as_str()).copied() else {
                continue;
            };
            // Settings only lists providers with actual usage; untouched providers stay hidden.
            if counters.requests == 0 && counters.input_tokens == 0 && counters.output_tokens == 0 {
                continue;
            }
            requests = requests.saturating_add(counters.requests);
            input_tokens = input_tokens.saturating_add(counters.input_tokens);
            output_tokens = output_tokens.saturating_add(counters.output_tokens);
            providers.push(ProviderUsage {
                provider,
                requests: counters.requests,
                input_tokens: counters.input_tokens,
                output_tokens: counters.output_tokens,
                total_tokens: counters.total_tokens(),
            });
        }

        UsageSummary {
            requests,
            input_tokens,
            output_tokens,
            total_tokens: input_tokens.saturating_add(output_tokens),
            providers,
            last_updated_at: self.last_updated_at,
        }
    }

    pub fn reset(&mut self) -> Result<UsageSummary, String> {
        self.providers.clear();
        self.last_updated_at = None;
        self.persist()?;
        Ok(self.summary())
    }

    fn persist(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let dir = path
            .parent()
            .ok_or_else(|| "Couldn't locate Wiri's usage folder.".to_string())?;
        fs::create_dir_all(dir)
            .map_err(|err| format!("Couldn't create Wiri's usage folder: {err}"))?;

        let file = UsageFile {
            version: USAGE_VERSION,
            providers: self.providers.clone(),
            last_updated_at: self.last_updated_at,
        };
        let mut json = serde_json::to_string_pretty(&file)
            .map_err(|err| format!("Couldn't serialize token usage: {err}"))?;
        json.push('\n');

        let tmp = dir.join(format!("{USAGE_FILE}.tmp"));
        fs::write(&tmp, json).map_err(|err| format!("Couldn't write token usage: {err}"))?;
        if let Err(first) = fs::rename(&tmp, path) {
            // Windows can refuse to replace an existing file in some edge cases (e.g. AV scan).
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path).map_err(|_| {
                let _ = fs::remove_file(&tmp);
                format!("Couldn't save token usage: {first}")
            })?;
        }
        Ok(())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn temp_usage_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir()
            .join(format!(
                "wiri-usage-test-{name}-{}-{nanos}",
                std::process::id()
            ))
            .join(USAGE_FILE)
    }

    fn cleanup(path: &Path) {
        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn records_totals_and_round_trips_to_disk() {
        let path = temp_usage_path("round-trip");
        let mut store = UsageStore::load_from_path(path.clone());
        let empty = store.summary();
        assert_eq!(empty.requests, 0);
        assert_eq!(empty.total_tokens, 0);
        assert!(empty.providers.is_empty());
        assert_eq!(empty.last_updated_at, None);

        store
            .record(UsageProvider::Openai, TokenUsage::new(120, 80))
            .unwrap();
        store
            .record(UsageProvider::Openai, TokenUsage::new(30, 20))
            .unwrap();
        // A compatible server that doesn't report usage still counts as a request.
        store
            .record(UsageProvider::OpenaiCompatible, TokenUsage::default())
            .unwrap();
        store
            .record(UsageProvider::Opencode, TokenUsage::new(15, 5))
            .unwrap();

        let summary = store.summary();
        assert_eq!(summary.requests, 4);
        assert_eq!(summary.input_tokens, 165);
        assert_eq!(summary.output_tokens, 105);
        assert_eq!(summary.total_tokens, 270);
        assert!(summary.last_updated_at.is_some());

        let openai = summary
            .providers
            .iter()
            .find(|row| row.provider == UsageProvider::Openai)
            .unwrap();
        assert_eq!(openai.requests, 2);
        assert_eq!(openai.input_tokens, 150);
        assert_eq!(openai.output_tokens, 100);
        assert_eq!(openai.total_tokens, 250);

        let compatible = summary
            .providers
            .iter()
            .find(|row| row.provider == UsageProvider::OpenaiCompatible)
            .unwrap();
        assert_eq!(compatible.requests, 1);
        assert_eq!(compatible.total_tokens, 0);

        let opencode = summary
            .providers
            .iter()
            .find(|row| row.provider == UsageProvider::Opencode)
            .unwrap();
        assert_eq!(opencode.requests, 1);
        assert_eq!(opencode.total_tokens, 20);

        // Providers with no usage at all are omitted from the breakdown.
        assert_eq!(summary.providers.len(), 3);
        assert!(summary
            .providers
            .iter()
            .all(|row| row.provider != UsageProvider::Anthropic));

        let reloaded = UsageStore::load_from_path(path.clone()).summary();
        assert_eq!(reloaded, summary);
        cleanup(&path);
    }

    #[test]
    fn reset_clears_persisted_usage() {
        let path = temp_usage_path("reset");
        let mut store = UsageStore::load_from_path(path.clone());
        store
            .record(UsageProvider::Anthropic, TokenUsage::new(10, 25))
            .unwrap();
        let after_reset = store.reset().unwrap();
        assert_eq!(after_reset.requests, 0);
        assert_eq!(after_reset.total_tokens, 0);
        assert!(after_reset.providers.is_empty());
        assert_eq!(after_reset.last_updated_at, None);

        let reloaded = UsageStore::load_from_path(path.clone()).summary();
        assert_eq!(reloaded.requests, 0);
        assert_eq!(reloaded.total_tokens, 0);
        assert!(reloaded.providers.is_empty());
        cleanup(&path);
    }

    #[test]
    fn corrupt_files_start_empty_and_unknown_providers_are_ignored_in_summary() {
        let path = temp_usage_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{not json").unwrap();
        let store = UsageStore::load_from_path(path.clone());
        assert_eq!(store.summary().requests, 0);

        let file = UsageFile {
            version: USAGE_VERSION,
            providers: HashMap::from([
                (
                    "openai".to_string(),
                    UsageCounters {
                        requests: 2,
                        input_tokens: 7,
                        output_tokens: 3,
                    },
                ),
                (
                    "future_provider".to_string(),
                    UsageCounters {
                        requests: 9,
                        input_tokens: 100,
                        output_tokens: 50,
                    },
                ),
            ]),
            last_updated_at: Some(42),
        };
        fs::write(&path, serde_json::to_string(&file).unwrap()).unwrap();
        let loaded = UsageStore::load_from_path(path.clone());
        let summary = loaded.summary();
        assert_eq!(summary.requests, 2);
        assert_eq!(summary.total_tokens, 10);
        assert_eq!(summary.last_updated_at, Some(42));
        // Only the active known provider is listed; zero providers and unknown keys stay hidden.
        assert_eq!(summary.providers.len(), 1);
        assert_eq!(summary.providers[0].provider, UsageProvider::Openai);
        assert!(summary
            .providers
            .iter()
            .all(|row| row.provider != UsageProvider::Anthropic));

        // Recording still works after recovery.
        let mut recovered = UsageStore::load_from_path(path.clone());
        recovered
            .record(UsageProvider::Openai, TokenUsage::new(1, 1))
            .unwrap();
        assert_eq!(recovered.summary().requests, 3);
        cleanup(&path);
    }

    #[test]
    fn counters_saturate_instead_of_overflowing() {
        let mut counters = UsageCounters {
            requests: u64::MAX,
            input_tokens: u64::MAX,
            output_tokens: u64::MAX,
        };
        counters.record(TokenUsage::new(u64::MAX, u64::MAX));
        assert_eq!(counters.requests, u64::MAX);
        assert_eq!(counters.input_tokens, u64::MAX);
        assert_eq!(counters.output_tokens, u64::MAX);
        assert_eq!(counters.total_tokens(), u64::MAX);
    }
}
