use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use url::Url;

use crate::hotkey;

pub const SETTINGS_FILE: &str = "settings.json";
pub const DEFAULT_HOTKEY: &str = "Ctrl+Shift+Space";
pub const DEFAULT_COPY_SHORTCUT: &str = "Ctrl+C";
pub const DEFAULT_EDIT_SHORTCUT: &str = "Ctrl+E";
pub const DEFAULT_SAVE_SHORTCUT: &str = "Ctrl+Enter";
pub const DEFAULT_SETTINGS_SHORTCUT: &str = "Ctrl+,";
pub const DEFAULT_NEWLINE_SHORTCUT: &str = "Shift+Enter";
pub const DEFAULT_SYSTEM_PROMPT: &str =
    "You are Wiri, a thoughtful desktop assistant. Answer directly and helpfully.";
pub const DEFAULT_TEMPERATURE: f32 = 0.4;
pub const MAX_SYSTEM_PROMPT_CHARS: usize = 8_000;
pub const MAX_MODEL_CHARS: usize = 200;
pub const MAX_BASE_URL_CHARS: usize = 2_048;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Openai,
    Anthropic,
    OpenaiCompatible,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Provider::Openai => "openai",
            Provider::Anthropic => "anthropic",
            Provider::OpenaiCompatible => "openai_compatible",
        }
    }

    /// Name used in user-facing error messages.
    pub fn label(self) -> &'static str {
        match self {
            Provider::Openai => "OpenAI",
            Provider::Anthropic => "Anthropic",
            Provider::OpenaiCompatible => "the custom endpoint",
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            Provider::Openai => "gpt-4.1-mini",
            Provider::Anthropic => "claude-sonnet-4-5",
            Provider::OpenaiCompatible => "llama3.2",
        }
    }

    pub fn default_base_url(self) -> &'static str {
        match self {
            Provider::Openai => "https://api.openai.com/v1",
            Provider::Anthropic => "https://api.anthropic.com/v1",
            Provider::OpenaiCompatible => "http://localhost:11434/v1",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "openai" => Ok(Provider::Openai),
            "anthropic" => Ok(Provider::Anthropic),
            "openai_compatible" => Ok(Provider::OpenaiCompatible),
            other => Err(format!("Unknown provider \"{other}\".")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Verbosity {
    Concise,
    #[default]
    Balanced,
    Detailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

/// How much reasoning effort Wiri asks the model to spend.
///
/// `Auto` sends no effort parameter at all so models/endpoints that don't support one keep
/// working; Low/Medium/High map to each provider's own effort parameter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
    #[default]
    Auto,
    Low,
    Medium,
    High,
}

impl Effort {
    pub fn api_value(self) -> Option<&'static str> {
        match self {
            Effort::Auto => None,
            Effort::Low => Some("low"),
            Effort::Medium => Some("medium"),
            Effort::High => Some("high"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub provider: Provider,
    pub model: String,
    pub base_url: String,
    pub system_prompt: String,
    pub verbosity: Verbosity,
    pub effort: Effort,
    /// Off (default): wait in the palette and show the answer inline. On: close immediately and
    /// notify when the answer is ready.
    pub background_answers: bool,
    /// Prefer the OpenCode CLI (agent tools + web search) when it is installed; otherwise fall
    /// back to calling the selected provider API directly.
    pub use_opencode: bool,
    /// Optional `provider/model` passed to `opencode run --model`. Empty uses OpenCode's default.
    pub opencode_model: String,
    pub temperature: f32,
    pub theme: Theme,
    pub hotkey: String,
    /// In-app shortcuts (editable in Settings → Shortcuts & startup).
    pub copy_shortcut: String,
    pub edit_shortcut: String,
    pub save_shortcut: String,
    pub settings_shortcut: String,
    pub newline_shortcut: String,
    pub launch_at_login: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            provider: Provider::Openai,
            model: Provider::Openai.default_model().to_string(),
            base_url: Provider::OpenaiCompatible.default_base_url().to_string(),
            system_prompt: DEFAULT_SYSTEM_PROMPT.to_string(),
            verbosity: Verbosity::Balanced,
            effort: Effort::Auto,
            background_answers: false,
            use_opencode: true,
            opencode_model: String::new(),
            temperature: DEFAULT_TEMPERATURE,
            theme: Theme::Light,
            hotkey: DEFAULT_HOTKEY.to_string(),
            copy_shortcut: DEFAULT_COPY_SHORTCUT.to_string(),
            edit_shortcut: DEFAULT_EDIT_SHORTCUT.to_string(),
            save_shortcut: DEFAULT_SAVE_SHORTCUT.to_string(),
            settings_shortcut: DEFAULT_SETTINGS_SHORTCUT.to_string(),
            newline_shortcut: DEFAULT_NEWLINE_SHORTCUT.to_string(),
            launch_at_login: false,
        }
    }
}

impl Settings {
    /// Accepts partial JSON (missing fields fall back to defaults) and ignores unknown fields,
    /// which keeps settings forward/backward compatible across Wiri releases.
    pub fn from_json_str(text: &str) -> Result<Self, String> {
        serde_json::from_str::<Settings>(text)
            .map_err(|err| format!("Couldn't read the settings file: {err}"))
    }

    pub fn to_json_pretty(&self) -> Result<String, String> {
        serde_json::to_string_pretty(self)
            .map(|mut json| {
                json.push('\n');
                json
            })
            .map_err(|err| format!("Couldn't serialize settings: {err}"))
    }

    /// Validates fields, trims whitespace and returns a normalized copy.
    pub fn validate(&self) -> Result<Self, String> {
        let mut next = self.clone();

        next.model = next.model.trim().to_string();
        if next.model.is_empty() {
            return Err("Model name can't be empty.".into());
        }
        if next.model.chars().count() > MAX_MODEL_CHARS {
            return Err(format!(
                "Model name is too long (maximum {MAX_MODEL_CHARS} characters)."
            ));
        }
        if next.model.chars().any(|c| c.is_control()) {
            return Err("Model name contains invalid characters.".into());
        }

        next.base_url = next.base_url.trim().trim_end_matches('/').to_string();
        if next.base_url.chars().count() > MAX_BASE_URL_CHARS {
            return Err("Base URL is too long.".into());
        }
        if next.provider == Provider::OpenaiCompatible {
            validate_base_url(&next.base_url)?;
        } else if next.base_url.is_empty() {
            // Keep an unused field populated with a sensible value so switching providers
            // in the UI always starts from a valid base URL.
            next.base_url = next.provider.default_base_url().to_string();
        }

        next.system_prompt = next.system_prompt.trim().to_string();
        if next.system_prompt.chars().count() > MAX_SYSTEM_PROMPT_CHARS {
            return Err(format!(
                "System prompt is too long (maximum {MAX_SYSTEM_PROMPT_CHARS} characters)."
            ));
        }

        next.opencode_model = next.opencode_model.trim().to_string();
        if next.opencode_model.chars().count() > MAX_MODEL_CHARS {
            return Err(format!(
                "OpenCode model name is too long (maximum {MAX_MODEL_CHARS} characters)."
            ));
        }
        if !next.opencode_model.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '-' | '_' | '.' | '/' | '#' | '~' | ':' | '@' | '+')
        }) {
            return Err(
                "OpenCode model contains invalid characters. Use a provider/model name like openai/gpt-4.1-mini."
                    .into(),
            );
        }

        if !next.temperature.is_finite() || !(0.0..=1.0).contains(&next.temperature) {
            return Err("Temperature must be between 0.0 and 1.0.".into());
        }

        next.hotkey = hotkey::normalize_hotkey(&next.hotkey)?;
        next.copy_shortcut = hotkey::normalize_hotkey(&next.copy_shortcut)?;
        next.edit_shortcut = hotkey::normalize_hotkey(&next.edit_shortcut)?;
        next.save_shortcut = hotkey::normalize_hotkey(&next.save_shortcut)?;
        next.settings_shortcut = hotkey::normalize_hotkey(&next.settings_shortcut)?;
        next.newline_shortcut = hotkey::normalize_hotkey(&next.newline_shortcut)?;

        let shortcuts = [
            ("Global shortcut", next.hotkey.as_str()),
            ("Open settings", next.settings_shortcut.as_str()),
            ("Copy answer", next.copy_shortcut.as_str()),
            ("Edit answer", next.edit_shortcut.as_str()),
            ("Save edited answer", next.save_shortcut.as_str()),
            ("New line in question", next.newline_shortcut.as_str()),
        ];
        for (index, (first_label, first)) in shortcuts.iter().enumerate() {
            for (second_label, second) in shortcuts.iter().skip(index + 1) {
                if first.eq_ignore_ascii_case(second) {
                    return Err(format!(
                        "{first_label} and {second_label} can't use the same shortcut. Choose a different combination."
                    ));
                }
            }
        }
        Ok(next)
    }

    pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
        app.path()
            .app_config_dir()
            .map(|dir| dir.join(SETTINGS_FILE))
            .map_err(|err| format!("Couldn't locate Wiri's config folder: {err}"))
    }

    /// Loads settings from disk. A missing, unreadable or invalid file falls back to defaults
    /// so a corrupt config can never prevent Wiri from starting.
    pub fn load(app: &AppHandle) -> Self {
        let path = match Self::config_path(app) {
            Ok(path) => path,
            Err(err) => {
                eprintln!("[wiri] {err}");
                return Self::default();
            }
        };
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Self::default(),
            Err(err) => {
                eprintln!("[wiri] Couldn't read settings at {}: {err}", path.display());
                return Self::default();
            }
        };
        match Self::from_json_str(&text).and_then(|s| s.validate()) {
            Ok(settings) => settings,
            Err(err) => {
                eprintln!(
                    "[wiri] Settings at {} are invalid ({err}); using defaults.",
                    path.display()
                );
                Self::default()
            }
        }
    }

    /// Persists settings with a write-then-rename so a crash can't leave a half-written file.
    pub fn save(&self, app: &AppHandle) -> Result<(), String> {
        let path = Self::config_path(app)?;
        let dir = path
            .parent()
            .ok_or_else(|| "Couldn't locate Wiri's config folder.".to_string())?;
        fs::create_dir_all(dir)
            .map_err(|err| format!("Couldn't create Wiri's config folder: {err}"))?;
        let json = self.to_json_pretty()?;
        let tmp = dir.join(format!("{SETTINGS_FILE}.tmp"));
        fs::write(&tmp, json).map_err(|err| format!("Couldn't write settings: {err}"))?;
        if let Err(first) = fs::rename(&tmp, &path) {
            // Windows can refuse to replace an existing file in some edge cases (e.g. AV scan).
            let _ = fs::remove_file(&path);
            fs::rename(&tmp, &path).map_err(|_| {
                let _ = fs::remove_file(&tmp);
                format!("Couldn't save settings: {first}")
            })?;
        }
        Ok(())
    }
}

fn validate_base_url(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Err("Base URL is required for an OpenAI-compatible provider.".into());
    }
    let parsed = Url::parse(raw).map_err(|_| {
        "Base URL isn't a valid URL. Include https:// (or http:// for a local server).".to_string()
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Base URL must start with https:// or http://.".into());
    }
    if parsed.host_str().is_none() {
        return Err("Base URL must include a host name.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Base URL can't include a username or password.".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Base URL can't include a query string or fragment.".into());
    }
    if raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Base URL can't contain spaces or control characters.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_valid_and_round_trip() {
        let defaults = Settings::default();
        let validated = defaults.validate().expect("defaults must validate");
        assert_eq!(validated, defaults);

        let json = defaults.to_json_pretty().unwrap();
        assert!(json.contains("\"launchAtLogin\": false"));
        assert!(json.contains("\"systemPrompt\""));
        assert!(json.contains("\"theme\": \"light\""));
        assert!(json.contains("\"effort\": \"auto\""));
        assert!(json.contains("\"backgroundAnswers\": false"));
        assert!(json.contains("\"useOpencode\": true"));
        assert!(json.contains("\"opencodeModel\": \"\""));
        assert!(json.contains("\"copyShortcut\": \"Ctrl+C\""));
        assert!(json.contains("\"editShortcut\": \"Ctrl+E\""));
        assert!(json.contains("\"saveShortcut\": \"Ctrl+Enter\""));
        assert!(json.contains("\"settingsShortcut\": \"Ctrl+,\""));
        assert!(json.contains("\"newlineShortcut\": \"Shift+Enter\""));
        assert_eq!(Settings::from_json_str(&json).unwrap(), defaults);

        let bg = Settings::from_json_str(r#"{"backgroundAnswers":true}"#).unwrap();
        assert!(bg.background_answers);
        let legacy = Settings::from_json_str(r#"{"model":"gpt-4.1-mini"}"#).unwrap();
        assert!(legacy.use_opencode);
        assert!(legacy.opencode_model.is_empty());
        assert_eq!(legacy.copy_shortcut, DEFAULT_COPY_SHORTCUT);
        assert_eq!(legacy.newline_shortcut, DEFAULT_NEWLINE_SHORTCUT);
    }

    #[test]
    fn in_app_shortcuts_validate_and_reject_conflicts() {
        let parsed = Settings::from_json_str(
            r#"{"copyShortcut":"ctrl+shift+c","settingsShortcut":"control+comma","newlineShortcut":"alt+enter"}"#,
        )
        .unwrap();
        let normalized = parsed.validate().unwrap();
        assert_eq!(normalized.copy_shortcut, "Ctrl+Shift+C");
        assert_eq!(normalized.settings_shortcut, "Ctrl+,");
        assert_eq!(normalized.newline_shortcut, "Alt+Enter");

        let duplicate = Settings {
            copy_shortcut: "Ctrl+E".into(),
            ..Settings::default()
        };
        assert!(duplicate.validate().is_err());

        let invalid = Settings {
            save_shortcut: "Enter".into(),
            ..Settings::default()
        };
        assert!(invalid.validate().is_err());
    }

    #[test]
    fn opencode_settings_validate_and_round_trip() {
        let parsed = Settings::from_json_str(
            r#"{"useOpencode":false,"opencodeModel":" openrouter/anthropic/claude-sonnet-4 "}"#,
        )
        .unwrap();
        assert!(!parsed.use_opencode);
        let normalized = parsed.validate().unwrap();
        assert_eq!(
            normalized.opencode_model,
            "openrouter/anthropic/claude-sonnet-4"
        );
        assert_eq!(
            Settings::from_json_str(&normalized.to_json_pretty().unwrap())
                .unwrap()
                .opencode_model,
            "openrouter/anthropic/claude-sonnet-4"
        );

        for bad in [
            "bad model",
            "openai/model&whoami",
            "openai/model\nnext",
            "bad\"quote",
            "openai/model\rnext",
            "openai/model(1)",
        ] {
            let invalid = Settings {
                opencode_model: bad.into(),
                ..Settings::default()
            };
            assert!(invalid.validate().is_err(), "expected {bad:?} to fail");
        }
        let too_long = Settings {
            opencode_model: "a".repeat(MAX_MODEL_CHARS + 1),
            ..Settings::default()
        };
        assert!(too_long.validate().is_err());
    }

    #[test]
    fn effort_round_trips_and_defaults_to_auto() {
        let high = Settings::from_json_str(r#"{"effort":"high"}"#).unwrap();
        assert_eq!(high.effort, Effort::High);
        assert_eq!(high.effort.api_value(), Some("high"));
        assert_eq!(Effort::Auto.api_value(), None);
        assert_eq!(Effort::Low.api_value(), Some("low"));
        assert_eq!(Effort::Medium.api_value(), Some("medium"));
        assert_eq!(
            Settings::from_json_str(&high.to_json_pretty().unwrap())
                .unwrap()
                .effort,
            Effort::High
        );

        let legacy = Settings::from_json_str(r#"{"hotkey":"Ctrl+Shift+K"}"#).unwrap();
        assert_eq!(legacy.effort, Effort::Auto);
    }

    #[test]
    fn theme_round_trips_and_defaults_to_light() {
        let dark = Settings::from_json_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(dark.theme, Theme::Dark);
        assert_eq!(
            Settings::from_json_str(&dark.to_json_pretty().unwrap())
                .unwrap()
                .theme,
            Theme::Dark
        );

        // Existing settings files written before themes were added keep working.
        let legacy = Settings::from_json_str(r#"{"hotkey":"Ctrl+Shift+K"}"#).unwrap();
        assert_eq!(legacy.theme, Theme::Light);
        assert_eq!(legacy.hotkey, "Ctrl+Shift+K");
    }

    #[test]
    fn partial_json_merges_with_defaults() {
        let parsed = Settings::from_json_str(
            r#"{"provider":"anthropic","model":"claude-test","unknown":1}"#,
        )
        .unwrap();
        assert_eq!(parsed.provider, Provider::Anthropic);
        assert_eq!(parsed.model, "claude-test");
        assert_eq!(parsed.hotkey, DEFAULT_HOTKEY);
        assert_eq!(parsed.temperature, DEFAULT_TEMPERATURE);
        assert_eq!(parsed.system_prompt, DEFAULT_SYSTEM_PROMPT);
        assert!(!parsed.launch_at_login);
        assert!(!parsed.background_answers);
        assert!(parsed.use_opencode);
        assert!(parsed.opencode_model.is_empty());
        assert_eq!(parsed.copy_shortcut, DEFAULT_COPY_SHORTCUT);
        assert_eq!(parsed.settings_shortcut, DEFAULT_SETTINGS_SHORTCUT);
    }

    #[test]
    fn invalid_json_is_rejected() {
        assert!(Settings::from_json_str("{not json").is_err());
    }

    #[test]
    fn validate_normalizes_fields() {
        let mut settings = Settings {
            model: "  gpt-4.1-mini  ".into(),
            base_url: "  https://example.com/v1///  ".into(),
            system_prompt: "  Be brief.  ".into(),
            hotkey: "shift+ctrl+k".into(),
            ..Settings::default()
        };
        let validated = settings.validate().unwrap();
        assert_eq!(validated.model, "gpt-4.1-mini");
        assert_eq!(validated.base_url, "https://example.com/v1");
        assert_eq!(validated.system_prompt, "Be brief.");
        assert_eq!(validated.hotkey, "Ctrl+Shift+K");

        settings.model = "   ".into();
        assert!(settings.validate().is_err());
        settings.model = "ok".into();
        settings.temperature = 1.5;
        assert!(settings.validate().is_err());
        settings.temperature = f32::NAN;
        assert!(settings.validate().is_err());
    }

    #[test]
    fn base_url_rules_for_compatible_providers() {
        let mut settings = Settings {
            provider: Provider::OpenaiCompatible,
            model: "llama3.2".into(),
            base_url: "http://localhost:11434/v1/".into(),
            ..Settings::default()
        };
        assert_eq!(
            settings.validate().unwrap().base_url,
            "http://localhost:11434/v1"
        );

        for bad in [
            "",
            "localhost:11434",
            "ftp://example.com/v1",
            "https://user:pass@example.com/v1",
            "https://example.com/v1?key=1",
            "https://example.com/v1#frag",
            "not a url",
        ] {
            settings.base_url = bad.into();
            assert!(settings.validate().is_err(), "expected {bad:?} to fail");
        }
    }

    #[test]
    fn non_custom_providers_ignore_an_empty_base_url() {
        let settings = Settings {
            provider: Provider::Anthropic,
            base_url: "".into(),
            ..Settings::default()
        };
        assert_eq!(
            settings.validate().unwrap().base_url,
            Provider::Anthropic.default_base_url()
        );
    }

    #[test]
    fn provider_parse_round_trip() {
        for provider in [
            Provider::Openai,
            Provider::Anthropic,
            Provider::OpenaiCompatible,
        ] {
            assert_eq!(Provider::parse(provider.as_str()).unwrap(), provider);
        }
        assert!(Provider::parse("other").is_err());
    }
}
