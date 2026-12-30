use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHotkey {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub super_key: bool,
    pub key: String,
}

impl ParsedHotkey {
    /// Canonical accelerator string: modifiers first (Ctrl, Alt, Shift, Super), then the key.
    /// This is accepted by `global-hotkey`'s parser and by Wiri's own validator.
    pub fn canonical(&self) -> String {
        let mut parts: Vec<&str> = Vec::with_capacity(5);
        if self.ctrl {
            parts.push("Ctrl");
        }
        if self.alt {
            parts.push("Alt");
        }
        if self.shift {
            parts.push("Shift");
        }
        if self.super_key {
            parts.push("Super");
        }
        parts.push(&self.key);
        parts.join("+")
    }
}

/// Parses a user-supplied shortcut into its canonical Wiri form.
pub fn normalize_hotkey(raw: &str) -> Result<String, String> {
    Ok(parse_hotkey(raw)?.canonical())
}

pub fn parse_hotkey(raw: &str) -> Result<ParsedHotkey, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Choose a shortcut, for example Ctrl+Shift+Space.".into());
    }
    if trimmed.len() > 64 {
        return Err("That shortcut is too long.".into());
    }

    let tokens: Vec<&str> = trimmed.split('+').map(str::trim).collect();
    if tokens.iter().any(|token| token.is_empty()) {
        return Err("That shortcut isn't formatted correctly. Example: Ctrl+Shift+Space.".into());
    }

    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut super_key = false;
    let mut key: Option<String> = None;

    for token in tokens {
        match token.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => {
                if ctrl {
                    return Err("Use each modifier only once. Example: Ctrl+Shift+Space.".into());
                }
                ctrl = true;
            }
            "alt" | "option" => {
                if alt {
                    return Err("Use each modifier only once. Example: Ctrl+Shift+Space.".into());
                }
                alt = true;
            }
            "shift" => {
                if shift {
                    return Err("Use each modifier only once. Example: Ctrl+Shift+Space.".into());
                }
                shift = true;
            }
            "super" | "win" | "meta" | "cmd" | "command" => {
                if super_key {
                    return Err("Use each modifier only once. Example: Ctrl+Shift+Space.".into());
                }
                super_key = true;
            }
            _ => {
                if key.is_some() {
                    return Err("Use only one non-modifier key. Example: Ctrl+Shift+Space.".into());
                }
                key = Some(normalize_key(token)?);
            }
        }
    }

    if !(ctrl || alt || shift || super_key) {
        return Err("Include at least one modifier (Ctrl, Alt, Shift, or Super).".into());
    }
    let key =
        key.ok_or_else(|| "Add a key to the shortcut, for example Space or K.".to_string())?;

    // A few combinations are owned by Windows. Catching the obvious ones in the UI beats a
    // cryptic registration failure, though Windows may reserve others at registration time.
    if super_key
        && !ctrl
        && !alt
        && !shift
        && matches!(
            key.as_str(),
            "L" | "D" | "E" | "I" | "R" | "S" | "X" | "Tab" | "Space"
        )
    {
        return Err(format!(
            "Win+{key} is reserved by Windows. Choose a different shortcut."
        ));
    }
    if ctrl && !alt && !shift && !super_key && matches!(key.as_str(), "Escape" | "Delete") {
        return Err(format!(
            "Ctrl+{key} is reserved by Windows. Choose a different shortcut."
        ));
    }
    if alt && !ctrl && !shift && !super_key && matches!(key.as_str(), "Tab" | "F4") {
        return Err(format!(
            "Alt+{key} is reserved by Windows. Choose a different shortcut."
        ));
    }

    Ok(ParsedHotkey {
        ctrl,
        alt,
        shift,
        super_key,
        key,
    })
}

fn normalize_key(token: &str) -> Result<String, String> {
    let upper = token.to_ascii_uppercase();
    let named = match upper.as_str() {
        "SPACE" => Some("Space"),
        "ENTER" | "RETURN" => Some("Enter"),
        "TAB" => Some("Tab"),
        "BACKSPACE" => Some("Backspace"),
        "DELETE" | "DEL" => Some("Delete"),
        "INSERT" | "INS" => Some("Insert"),
        "HOME" => Some("Home"),
        "END" => Some("End"),
        "PAGEUP" | "PGUP" => Some("PageUp"),
        "PAGEDOWN" | "PGDN" => Some("PageDown"),
        "UP" | "ARROWUP" => Some("Up"),
        "DOWN" | "ARROWDOWN" => Some("Down"),
        "LEFT" | "ARROWLEFT" => Some("Left"),
        "RIGHT" | "ARROWRIGHT" => Some("Right"),
        "," | "COMMA" => Some(","),
        "." | "PERIOD" => Some("."),
        "/" | "SLASH" => Some("/"),
        ";" | "SEMICOLON" => Some(";"),
        "'" | "QUOTE" => Some("'"),
        "[" | "BRACKETLEFT" => Some("["),
        "]" | "BRACKETRIGHT" => Some("]"),
        "\\" | "BACKSLASH" => Some("\\"),
        "-" | "MINUS" => Some("-"),
        "=" | "EQUAL" => Some("="),
        "`" | "BACKQUOTE" => Some("`"),
        _ => None,
    };
    if let Some(name) = named {
        return Ok(name.to_string());
    }

    // "KeyK" and "Digit1" are accepted for convenience, in addition to plain "K" / "1".
    let compact = upper
        .strip_prefix("KEY")
        .filter(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_alphabetic())
        .or_else(|| {
            upper
                .strip_prefix("DIGIT")
                .filter(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit())
        })
        .unwrap_or(upper.as_str());

    if compact.len() == 1 {
        let ch = compact.as_bytes()[0] as char;
        if ch.is_ascii_alphanumeric() {
            return Ok(ch.to_ascii_uppercase().to_string());
        }
    }

    if let Some(rest) = compact.strip_prefix('F') {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(number) = rest.parse::<u8>() {
                if (1..=24).contains(&number) {
                    return Ok(format!("F{number}"));
                }
            }
        }
        return Err(format!(
            "Unsupported function key \"{token}\". Use F1 through F24."
        ));
    }

    Err(format!(
        "Unsupported key \"{token}\". Use letters, numbers, F1–F24, Space, Enter, or navigation keys."
    ))
}

fn to_shortcut(hotkey: &str) -> Result<Shortcut, String> {
    let canonical = normalize_hotkey(hotkey)?;
    canonical
        .parse::<Shortcut>()
        .map_err(|_| format!("{canonical} isn't a shortcut Windows can register."))
}

/// Registers a shortcut at startup. Returns a user-readable error to surface in Settings.
pub fn register_initial(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let shortcut = to_shortcut(hotkey)?;
    app.global_shortcut().register(shortcut).map_err(|_| {
        format!(
            "Couldn't register {hotkey}. It may already be in use by Windows or another app. Pick a different shortcut in Settings."
        )
    })
}

/// Swaps the active global shortcut. If the new combination cannot be registered, the old one
/// is restored. The error string also reports a failed rollback so the caller can warn the user.
pub fn swap_registration(app: &AppHandle, old: &str, new: &str) -> Result<(), String> {
    let new_shortcut = to_shortcut(new)?;
    let old_shortcut = to_shortcut(old).ok();
    let manager = app.global_shortcut();

    if let Some(shortcut) = old_shortcut {
        // It may not currently be registered (for example if startup registration failed).
        let _ = manager.unregister(shortcut);
    }

    match manager.register(new_shortcut) {
        Ok(()) => Ok(()),
        Err(_) => {
            let restored = old_shortcut
                .map(|shortcut| manager.register(shortcut).is_ok())
                .unwrap_or(false);
            if restored {
                Err(format!(
                    "Couldn't register {new}. It may already be in use by Windows or another app. Your previous shortcut ({old}) is still active."
                ))
            } else {
                Err(format!(
                    "Couldn't register {new}. It may already be in use by Windows or another app. Your previous shortcut ({old}) couldn't be restored either — choose a different shortcut."
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_default_and_common_hotkeys() {
        assert_eq!(
            normalize_hotkey("Ctrl+Shift+Space").unwrap(),
            "Ctrl+Shift+Space"
        );
        assert_eq!(
            normalize_hotkey("shift+control+space").unwrap(),
            "Ctrl+Shift+Space"
        );
        assert_eq!(normalize_hotkey(" option + k ").unwrap(), "Alt+K");
        assert_eq!(normalize_hotkey("Alt+Shift+K").unwrap(), "Alt+Shift+K");
        assert_eq!(normalize_hotkey("win+ctrl+f2").unwrap(), "Ctrl+Super+F2");
        assert_eq!(normalize_hotkey("ctrl+,").unwrap(), "Ctrl+,");
        assert_eq!(
            normalize_hotkey("alt+shift+enter").unwrap(),
            "Alt+Shift+Enter"
        );
    }

    #[test]
    fn canonical_order_puts_modifiers_before_keys() {
        assert_eq!(
            normalize_hotkey("win+shift+ctrl+alt+k").unwrap(),
            "Ctrl+Alt+Shift+Super+K"
        );
        assert_eq!(
            normalize_hotkey("super+shift+space").unwrap(),
            "Shift+Super+Space"
        );
        assert!(normalize_hotkey("CmdOrCtrl+Shift+K").is_err());
        assert!(normalize_hotkey("option+alt+K").is_err());
    }

    #[test]
    fn parses_aliases_and_key_names() {
        let parsed = parse_hotkey("Control+Alt+Space").unwrap();
        assert!(parsed.ctrl && parsed.alt && !parsed.shift && !parsed.super_key);
        assert_eq!(parsed.key, "Space");
        assert_eq!(normalize_hotkey("ctrl+arrowup").unwrap(), "Ctrl+Up");
        assert_eq!(normalize_hotkey("ctrl+digit1").unwrap(), "Ctrl+1");
        assert_eq!(normalize_hotkey("ctrl+keya").unwrap(), "Ctrl+A");
        assert_eq!(normalize_hotkey("Ctrl+F12").unwrap(), "Ctrl+F12");
        assert_eq!(normalize_hotkey("Ctrl+PageDown").unwrap(), "Ctrl+PageDown");
    }

    #[test]
    fn rejects_invalid_or_dangerous_shortcuts() {
        for invalid in [
            "",
            "Space",
            "Shift",
            "Ctrl",
            "Ctrl+",
            "Ctrl+A+B",
            "Ctrl+F25",
            "Ctrl+F0",
            "Ctrl+Escape",
            "Alt+F4",
            "Alt+Tab",
            "Win+L",
            "Super+R",
            "Ctrl+Plus",
            "Ctrl+😀",
        ] {
            assert!(
                parse_hotkey(invalid).is_err(),
                "expected {invalid:?} to fail"
            );
        }
    }

    #[test]
    fn canonical_strings_are_accepted_by_global_hotkey() {
        for valid in [
            "Ctrl+Shift+Space",
            "Ctrl+Alt+Shift+Super+K",
            "Alt+Shift+F2",
            "Ctrl+1",
            "Ctrl+Enter",
            "Ctrl+Up",
            "Super+Shift+Space",
        ] {
            let canonical = normalize_hotkey(valid).unwrap();
            assert!(
                canonical.parse::<Shortcut>().is_ok(),
                "global-hotkey rejected {canonical}"
            );
        }
    }
}
