use std::fmt;

use crate::settings::Provider;

/// Service name under which keys are stored in Windows Credential Manager.
pub const KEYRING_SERVICE: &str = "com.wiri.app";
/// Development-only fallback used on non-Windows hosts. Never read on Windows.
#[cfg(not(windows))]
pub const ENV_FALLBACK_VAR: &str = "WIRI_API_KEY";
const MAX_API_KEY_BYTES: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    /// Secure storage is not available on this platform.
    #[cfg_attr(windows, allow(dead_code))]
    Unavailable(String),
    /// The caller supplied something that doesn't look like an API key.
    Invalid(String),
    /// The OS credential store failed.
    Backend(String),
}

impl fmt::Display for SecretError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SecretError::Unavailable(message)
            | SecretError::Invalid(message)
            | SecretError::Backend(message) => f.write_str(message),
        }
    }
}

/// Whether Wiri can persist API keys on this platform.
pub fn is_available() -> bool {
    cfg!(windows)
}

/// Keyring account name for a provider. Kept separate per provider so switching providers
/// doesn't overwrite the other provider's key.
pub fn account_name(provider: Provider) -> String {
    format!("api-key:{}", provider.as_str())
}

/// Trims and checks an API key without ever echoing its contents in an error message.
pub fn validate_api_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Err("API key can't be empty.".into());
    }
    if key.len() > MAX_API_KEY_BYTES {
        return Err(format!(
            "That API key is too long (maximum {MAX_API_KEY_BYTES} characters)."
        ));
    }
    if !key.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) {
        return Err(
            "That API key contains unexpected characters. Paste the key again without spaces or line breaks."
                .into(),
        );
    }
    Ok(key.to_string())
}

pub fn get_api_key(provider: Provider) -> Result<Option<String>, SecretError> {
    platform::get(provider)
}

pub fn set_api_key(provider: Provider, raw: &str) -> Result<(), SecretError> {
    let key = validate_api_key(raw).map_err(SecretError::Invalid)?;
    platform::set(provider, &key)
}

pub fn delete_api_key(provider: Provider) -> Result<(), SecretError> {
    platform::delete(provider)
}

/// True when a key is present. Backend errors are treated as "not configured" here; the ask
/// command performs the strict lookup and reports the OS error if one occurs.
pub fn has_key(provider: Provider) -> bool {
    matches!(get_api_key(provider), Ok(Some(_)))
}

#[cfg(windows)]
mod platform {
    use super::*;
    use keyring::{Entry, Error as KeyringError};

    fn entry(provider: Provider) -> Result<Entry, SecretError> {
        Entry::new(KEYRING_SERVICE, &account_name(provider)).map_err(map_keyring_error)
    }

    fn map_keyring_error(err: KeyringError) -> SecretError {
        // Keyring errors describe the credential-store failure, never the stored secret.
        SecretError::Backend(format!("Windows Credential Manager: {err}"))
    }

    pub fn get(provider: Provider) -> Result<Option<String>, SecretError> {
        let entry = entry(provider)?;
        match entry.get_password() {
            Ok(password) if password.trim().is_empty() => Ok(None),
            Ok(password) => Ok(Some(password)),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(err) => Err(map_keyring_error(err)),
        }
    }

    pub fn set(provider: Provider, key: &str) -> Result<(), SecretError> {
        entry(provider)?
            .set_password(key)
            .map_err(map_keyring_error)
    }

    pub fn delete(provider: Provider) -> Result<(), SecretError> {
        match entry(provider)?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(err) => Err(map_keyring_error(err)),
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn get(_provider: Provider) -> Result<Option<String>, SecretError> {
        Ok(std::env::var(ENV_FALLBACK_VAR)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty()))
    }

    pub fn set(_provider: Provider, _key: &str) -> Result<(), SecretError> {
        Err(SecretError::Unavailable(format!(
            "Secure API key storage uses Windows Credential Manager and is only available on Windows. For local UI development, set the {ENV_FALLBACK_VAR} environment variable instead."
        )))
    }

    pub fn delete(_provider: Provider) -> Result<(), SecretError> {
        Err(SecretError::Unavailable(format!(
            "Secure API key storage uses Windows Credential Manager and is only available on Windows. Unset {ENV_FALLBACK_VAR} to remove the development fallback key."
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_api_keys_without_echoing_them() {
        assert_eq!(validate_api_key("  sk-test-123  ").unwrap(), "sk-test-123");
        assert!(validate_api_key("").is_err());
        assert!(validate_api_key("   ").is_err());
        assert!(validate_api_key("sk-test\nnext").is_err());
        assert!(validate_api_key("sk-test with space").is_err());
        assert!(validate_api_key("sk-tést").is_err());
        let too_long = "a".repeat(MAX_API_KEY_BYTES + 1);
        assert!(validate_api_key(&too_long).is_err());

        // Errors must never contain the rejected secret.
        let err = validate_api_key("sk-secret\nvalue").unwrap_err();
        assert!(!err.contains("sk-secret"));
        assert!(!err.contains("value"));
    }

    #[test]
    fn account_names_are_per_provider() {
        assert_eq!(account_name(Provider::Openai), "api-key:openai");
        assert_eq!(account_name(Provider::Anthropic), "api-key:anthropic");
        assert_eq!(
            account_name(Provider::OpenaiCompatible),
            "api-key:openai_compatible"
        );
        assert_eq!(KEYRING_SERVICE, "com.wiri.app");
    }
}
