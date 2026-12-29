use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::llm::{build_system_prompt, AskError, AskStatus};
use crate::settings::Settings;
use crate::usage::TokenUsage;
use crate::EVENT_ASK_STATUS;

/// Explicit override for unusual installs; otherwise PATH and the usual install folders are used.
pub const OPENCODE_ENV_OVERRIDE: &str = "WIRI_OPENCODE_PATH";
/// Agent used for Wiri questions. The read-only plan agent supports reading files, shell and web
/// tools but cannot edit the user's workspace, which keeps desktop questions safer.
pub const OPENCODE_AGENT: &str = "plan";
const OPENCODE_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_STDERR_BYTES: u64 = 64 * 1024;
const MAX_DETAIL_CHARS: usize = 240;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenCodeBinary {
    pub path: PathBuf,
}

/// Detection result shown in Settings → AI provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeInfo {
    pub available: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOutcome {
    pub text: String,
    pub usage: TokenUsage,
    pub cancelled: bool,
}

#[derive(Debug)]
pub enum RunError {
    /// The CLI could not be started (missing, removed, or inaccessible). Callers fall back to
    /// the configured provider API.
    Unavailable(String),
    /// The CLI ran and reported a user-facing failure.
    Ask(AskError),
}

pub fn info() -> OpenCodeInfo {
    match detect() {
        Some(binary) => OpenCodeInfo {
            available: true,
            path: Some(binary.path.display().to_string()),
        },
        None => OpenCodeInfo {
            available: false,
            path: None,
        },
    }
}

pub fn detect() -> Option<OpenCodeBinary> {
    if let Some(path) = env_path(OPENCODE_ENV_OVERRIDE) {
        if is_usable(&path) {
            return Some(OpenCodeBinary { path });
        }
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    dirs.extend(known_dirs());
    if let Some(path) = find_in_dirs(&dirs) {
        return Some(OpenCodeBinary { path });
    }

    #[cfg(windows)]
    if let Some(path) = find_zed_opencode() {
        return Some(OpenCodeBinary { path });
    }

    None
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn home_dir_env() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        env_path("USERPROFILE").or_else(|| env_path("HOME"))
    }
    #[cfg(not(windows))]
    {
        env_path("HOME")
    }
}

fn known_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home_dir_env() {
        dirs.push(home.join(".opencode").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join("bin"));
        dirs.push(home.join(".bun").join("bin"));
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = env_path("APPDATA") {
            dirs.push(appdata.join("npm"));
        }
        if let Some(local) = env_path("LOCALAPPDATA") {
            dirs.push(local.join("Programs").join("opencode"));
            dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(profile) = env_path("USERPROFILE") {
            dirs.push(profile.join("scoop").join("shims"));
        }
    }
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
    }
    dirs
}

/// Zed's external-agent manager downloads OpenCode CLI builds into its own registry folder
/// instead of putting them on PATH. Treat the newest one as a valid install fallback.
#[cfg(windows)]
fn find_zed_opencode() -> Option<PathBuf> {
    let local = env_path("LOCALAPPDATA")?;
    let registry = local
        .join("Zed")
        .join("external_agents")
        .join("registry")
        .join("opencode");
    let entries = std::fs::read_dir(registry).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path().join("opencode.exe"))
        .filter(|path| is_usable(path))
        .collect();
    candidates.sort();
    candidates.pop()
}

fn candidate_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["opencode.exe", "opencode.cmd", "opencode.bat", "opencode"]
    }
    #[cfg(not(windows))]
    {
        &["opencode"]
    }
}

fn find_in_dirs(dirs: &[PathBuf]) -> Option<PathBuf> {
    for dir in dirs {
        for name in candidate_names() {
            let candidate = dir.join(name);
            if is_usable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_usable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.is_file()
        && std::fs::metadata(path)
            .map(|meta| meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_usable(path: &Path) -> bool {
    path.is_file()
}

/// Builds the self-contained prompt handed to `opencode run` on stdin.
pub fn build_prompt(settings: &Settings, prompt: &str, context: &[(String, String)]) -> String {
    let mut out = String::new();
    let system = build_system_prompt(settings);
    if !system.trim().is_empty() {
        out.push_str("Follow these instructions for your answer:\n");
        out.push_str(system.trim());
        out.push_str("\n\n");
    }
    out.push_str(
        "You may use your available tools, including web search, when they help make the answer accurate. Return only the final answer for the user in Markdown.\n\n",
    );
    if !context.is_empty() {
        out.push_str("Conversation so far (oldest first):\n");
        for (query, answer) in context {
            out.push_str("\nUser: ");
            out.push_str(query.trim());
            out.push_str("\nAssistant: ");
            out.push_str(answer.trim());
            out.push('\n');
        }
        out.push('\n');
    }
    out.push_str("User question:\n");
    out.push_str(prompt.trim());
    out.push('\n');
    out
}

pub fn build_args(settings: &Settings) -> Vec<String> {
    let mut args = vec![
        "run".to_string(),
        "--format".to_string(),
        "json".to_string(),
        "--agent".to_string(),
        OPENCODE_AGENT.to_string(),
    ];
    let model = settings.opencode_model.trim();
    if !model.is_empty() {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    args
}

#[cfg(windows)]
fn needs_cmd_shim(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

fn configure_command(mut command: Command) -> Command {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // Never flash a console window when Wiri (a GUI app) spawns the CLI.
        command.creation_flags(0x0800_0000);
    }
    command
}

fn command_for(binary: &OpenCodeBinary, settings: &Settings) -> Command {
    let args = build_args(settings);
    #[cfg(windows)]
    if needs_cmd_shim(&binary.path) {
        // cmd.exe has its own quoting rules; raw_arg is required to wrap the whole /C line so
        // paths containing spaces keep working. The model setting is validated to safe ASCII.
        let mut command = Command::new("cmd.exe");
        command.args(["/D", "/V:OFF", "/S", "/C"]);
        let mut line = format!("\"{}\"", binary.path.display());
        for arg in &args {
            line.push(' ');
            line.push_str(arg);
        }
        command.raw_arg(format!("\"{line}\""));
        return configure_command(command);
    }
    let mut command = Command::new(&binary.path);
    command.args(&args);
    configure_command(command)
}

/// Runs OpenCode for one Wiri question. Uses the read-only `plan` agent so it can call tools
/// and search the web without modifying files.
pub async fn run(
    app: &AppHandle,
    request_id: &str,
    prompt: &str,
    context: &[(String, String)],
    settings: &Settings,
    binary: &OpenCodeBinary,
    token: &CancellationToken,
) -> Result<RunOutcome, RunError> {
    let prompt_text = build_prompt(settings, prompt, context);
    let mut command = command_for(binary, settings);
    if let Ok(home) = app.path().home_dir() {
        if home.is_dir() {
            command.current_dir(home);
        }
    }
    run_process(command, prompt_text, request_id, token, |status| {
        let _ = app.emit(EVENT_ASK_STATUS, status);
    })
    .await
}

async fn run_process<F>(
    mut command: Command,
    prompt: String,
    request_id: &str,
    token: &CancellationToken,
    mut on_status: F,
) -> Result<RunOutcome, RunError>
where
    F: FnMut(AskStatus),
{
    let mut child = command
        .spawn()
        .map_err(|err| RunError::Unavailable(err.to_string()))?;

    let stdin = child.stdin.take();
    let stdin_task = tokio::spawn(async move {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(prompt.as_bytes()).await;
            let _ = stdin.write_all(b"\n").await;
            let _ = stdin.shutdown().await;
        }
    });

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (line_tx, mut line_rx) = mpsc::unbounded_channel::<String>();
    let stdout_task = tokio::spawn(async move {
        let Some(stdout) = stdout else {
            return;
        };
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
                    if line_tx.send(trimmed).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let stderr_task = tokio::spawn(async move {
        let Some(stderr) = stderr else {
            return String::new();
        };
        let mut buf = Vec::new();
        let _ = stderr.take(MAX_STDERR_BYTES).read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut parser = EventParser::new();
    let mut last_status: Option<String> = None;
    let mut cancelled = false;
    let mut timed_out = false;
    let deadline = tokio::time::sleep(OPENCODE_TIMEOUT);
    tokio::pin!(deadline);

    loop {
        tokio::select! {
            _ = token.cancelled() => {
                cancelled = true;
                break;
            }
            _ = &mut deadline => {
                timed_out = true;
                break;
            }
            line = line_rx.recv() => {
                match line {
                    Some(line) => {
                        if let Some(status) = parser.process_line(&line) {
                            if last_status.as_deref() != Some(status.as_str()) {
                                last_status = Some(status.clone());
                                on_status(AskStatus {
                                    request_id: request_id.to_string(),
                                    status,
                                });
                            }
                        }
                    }
                    None => break,
                }
            }
        }
    }

    if !cancelled && !timed_out {
        let waited = tokio::select! {
            _ = token.cancelled() => {
                cancelled = true;
                let _ = child.start_kill();
                let _ = child.wait().await;
                None
            }
            _ = &mut deadline => {
                timed_out = true;
                let _ = child.start_kill();
                let _ = child.wait().await;
                None
            }
            status = child.wait() => Some(status),
        };
        if cancelled || timed_out {
            // The process was killed above.
        } else {
            let status = match waited {
                Some(Ok(status)) => Some(status),
                Some(Err(err)) => {
                    return Err(RunError::Unavailable(err.to_string()));
                }
                None => None,
            };
            let _ = stdout_task.await;
            let stderr_text = stderr_task.await.unwrap_or_default();
            let _ = stdin_task.await;
            return finish_run(parser, status, stderr_text);
        }
    }

    let _ = child.start_kill();
    let _ = child.wait().await;
    stdout_task.abort();
    stderr_task.abort();
    stdin_task.abort();

    if cancelled {
        return Ok(RunOutcome {
            text: String::new(),
            usage: TokenUsage::default(),
            cancelled: true,
        });
    }
    if timed_out {
        return Err(RunError::Ask(AskError::new(
            "timeout",
            "OpenCode took too long to answer. Try again, or ask a narrower question.",
            true,
        )));
    }
    Err(RunError::Ask(AskError::new(
        "opencode",
        "OpenCode stopped unexpectedly before answering.",
        true,
    )))
}

fn finish_run(
    parser: EventParser,
    status: Option<std::process::ExitStatus>,
    stderr_text: String,
) -> Result<RunOutcome, RunError> {
    if let Some(error) = &parser.error {
        return Err(RunError::Ask(map_failure(error)));
    }
    let text = parser.final_text();
    let exit_ok = status.is_some_and(|status| status.success());
    if text.trim().is_empty() || !exit_ok {
        let detail = if !stderr_text.trim().is_empty() {
            tail_detail(&stderr_text)
        } else {
            match status.and_then(|status| status.code()) {
                Some(code) if !exit_ok => format!("opencode exited with status {code}"),
                _ => String::new(),
            }
        };
        let error = if detail.is_empty() && exit_ok {
            AskError::new(
                "opencode",
                "OpenCode returned an empty answer. Try asking again or pick another OpenCode model.",
                true,
            )
        } else {
            map_failure(&detail)
        };
        return Err(RunError::Ask(error));
    }
    Ok(RunOutcome {
        text,
        usage: parser.usage,
        cancelled: false,
    })
}

#[derive(Debug)]
struct EventParser {
    text: String,
    last_text_message: Option<String>,
    plain: String,
    usage: TokenUsage,
    error: Option<String>,
}

impl EventParser {
    fn new() -> Self {
        Self {
            text: String::new(),
            last_text_message: None,
            plain: String::new(),
            usage: TokenUsage::default(),
            error: None,
        }
    }

    /// Parses one JSONL event line and returns a progress label when a tool starts/finishes.
    fn process_line(&mut self, line: &str) -> Option<String> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let value: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(_) => {
                if !trimmed.starts_with('{') {
                    self.plain.push_str(trimmed);
                    self.plain.push('\n');
                }
                return None;
            }
        };
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        let part = value.get("part");
        match kind {
            "error" => {
                if let Some(detail) = extract_error_detail(&value) {
                    self.error = Some(detail);
                }
                None
            }
            "text" => {
                if let Some(text) = part
                    .and_then(|part| part.get("text"))
                    .and_then(Value::as_str)
                    .or_else(|| value.get("text").and_then(Value::as_str))
                {
                    let message_id = part
                        .and_then(|part| part.get("messageID"))
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    if message_id.is_some() && message_id != self.last_text_message {
                        self.text.clear();
                        self.last_text_message = message_id;
                    }
                    self.text.push_str(text);
                }
                None
            }
            "tool_use" => {
                let part = part?;
                let tool = part.get("tool").and_then(Value::as_str).unwrap_or("");
                Some(tool_status(tool))
            }
            "step_finish" => {
                if let Some(tokens) = part
                    .and_then(|part| part.get("tokens"))
                    .or_else(|| value.get("tokens"))
                {
                    self.add_usage(tokens);
                }
                None
            }
            _ => None,
        }
    }

    fn add_usage(&mut self, tokens: &Value) {
        let number = |key: &str| tokens.get(key).and_then(Value::as_u64).unwrap_or(0);
        let cache = tokens.get("cache");
        let cache_read = cache
            .and_then(|cache| cache.get("read"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cache_write = cache
            .and_then(|cache| cache.get("write"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let input = number("input")
            .saturating_add(cache_read)
            .saturating_add(cache_write);
        let output = number("output").saturating_add(number("reasoning"));
        self.usage.input_tokens = self.usage.input_tokens.saturating_add(input);
        self.usage.output_tokens = self.usage.output_tokens.saturating_add(output);
    }

    fn final_text(&self) -> String {
        if !self.text.trim().is_empty() {
            self.text.trim().to_string()
        } else {
            self.plain.trim().to_string()
        }
    }
}

fn tool_status(tool: &str) -> String {
    match tool {
        "websearch" | "web_search" => "Searching the web…",
        "webfetch" | "web_fetch" => "Reading a web page…",
        "shell" | "bash" => "Running a command…",
        "read" => "Reading a file…",
        "grep" | "glob" | "list" => "Searching files…",
        "edit" | "write" => "Updating a file…",
        "execute" | "code" => "Running code…",
        "task" | "subagent" => "Running a helper agent…",
        "todowrite" | "todo" => "Planning…",
        _ => "Using a tool…",
    }
    .to_string()
}

pub fn extract_error_detail(value: &Value) -> Option<String> {
    let error = value.get("error")?;
    if let Some(message) = error.get("message").and_then(Value::as_str) {
        return Some(message.to_string());
    }
    if let Some(message) = error.pointer("/data/message").and_then(Value::as_str) {
        return Some(message.to_string());
    }
    if let Some(data) = error.get("data").and_then(Value::as_str) {
        return Some(data.to_string());
    }
    if let Some(name) = error.get("name").and_then(Value::as_str) {
        return Some(name.to_string());
    }
    if let Some(text) = error.as_str() {
        return Some(text.to_string());
    }
    None
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
                continue;
            }
            if chars.peek() == Some(&']') {
                chars.next();
                while let Some(next) = chars.next() {
                    if next == '\x07' {
                        break;
                    }
                    if next == '\x1b' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
                continue;
            }
        }
        out.push(ch);
    }
    out
}

fn clean_detail(raw: &str) -> String {
    let stripped = strip_ansi(raw);
    let normalized = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = normalized.chars().take(MAX_DETAIL_CHARS).collect();
    if normalized.chars().count() > MAX_DETAIL_CHARS {
        out.push('…');
    }
    out.trim().to_string()
}

fn tail_detail(stderr_text: &str) -> String {
    let stripped = strip_ansi(stderr_text);
    let lines: Vec<&str> = stripped
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(3);
    clean_detail(&lines[start..].join(" "))
}

pub fn map_failure(raw: &str) -> AskError {
    let detail = clean_detail(raw);
    let lowered = detail.to_ascii_lowercase();
    if detail.is_empty() {
        return AskError::new(
            "opencode",
            "OpenCode couldn't answer. Run `opencode run` in a terminal to check its setup.",
            true,
        );
    }
    let detail_sentence = format!("{}.", detail.trim_end_matches('.'));
    if lowered.contains("api key")
        || lowered.contains("apikey")
        || lowered.contains("api_key")
        || lowered.contains("auth")
        || lowered.contains("credential")
        || lowered.contains("unauthorized")
        || lowered.contains("login")
    {
        AskError::new(
            "opencode",
            format!(
                "OpenCode couldn't authenticate with its provider: {detail_sentence} Run `opencode auth` in a terminal or configure a model, or turn off \"Use OpenCode\" in Settings."
            ),
            false,
        )
    } else if lowered.contains("model unavailable")
        || lowered.contains("model not found")
        || lowered.contains("no-route")
        || lowered.contains("unknown model")
    {
        AskError::new(
            "opencode",
            format!(
                "OpenCode couldn't use its model: {detail_sentence} Set an OpenCode model in Settings or configure OpenCode's default model."
            ),
            false,
        )
    } else if lowered.contains("rate limit") || lowered.contains("too many requests") {
        AskError::new(
            "opencode",
            format!("OpenCode's provider is rate-limiting requests right now. Try again in a moment. Details: {detail}"),
            true,
        )
    } else {
        AskError::new(
            "opencode",
            format!("OpenCode couldn't answer: {detail}"),
            true,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wiri-opencode-test-{name}-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_executable(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        #[cfg(not(unix))]
        {
            let _ = path;
        }
    }

    #[test]
    fn finds_opencode_in_candidate_dirs() {
        let dir = temp_dir("detect");
        let name = candidate_names()[0];
        let executable = dir.join(name);
        fs::write(&executable, "fake").unwrap();
        make_executable(&executable);
        assert_eq!(find_in_dirs(std::slice::from_ref(&dir)), Some(executable));
        let _ = fs::remove_dir_all(&dir);
        assert!(find_in_dirs(&[]).is_none());
    }

    #[test]
    fn prompt_includes_system_instructions_context_and_question() {
        let settings = Settings {
            system_prompt: "You are terse.".into(),
            ..Settings::default()
        };
        let context = vec![
            ("First question".to_string(), "First answer".to_string()),
            ("Second question".to_string(), "Second answer".to_string()),
        ];
        let prompt = build_prompt(&settings, "Follow-up?", &context);
        assert!(prompt.contains("You are terse."));
        assert!(prompt.contains("Conversation so far"));
        assert!(prompt.contains("User: First question\nAssistant: First answer"));
        assert!(prompt.contains("User: Second question\nAssistant: Second answer"));
        assert!(prompt.contains("User question:\nFollow-up?"));
        assert!(prompt.contains("web search"));
    }

    #[test]
    fn args_include_plan_agent_and_optional_model() {
        let mut settings = Settings::default();
        assert_eq!(
            build_args(&settings),
            vec!["run", "--format", "json", "--agent", "plan"]
        );
        settings.opencode_model = "  openrouter/anthropic/claude-sonnet-4  ".into();
        assert_eq!(
            build_args(&settings),
            vec![
                "run",
                "--format",
                "json",
                "--agent",
                "plan",
                "--model",
                "openrouter/anthropic/claude-sonnet-4"
            ]
        );
    }

    #[test]
    fn parses_json_events_text_tools_and_usage() {
        let mut parser = EventParser::new();
        let events = [
            r#"{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start","messageID":"m1"}}"#,
            r#"{"type":"tool_use","part":{"type":"tool","tool":"websearch","messageID":"m1"}}"#,
            r#"{"type":"text","part":{"type":"text","messageID":"m2","text":"Working note"}}"#,
            r#"{"type":"tool_use","part":{"type":"tool","tool":"shell","messageID":"m2"}}"#,
            r#"{"type":"text","part":{"type":"text","messageID":"m3","text":"Final answer"}}"#,
            r#"{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":10,"output":2,"reasoning":3,"cache":{"read":4,"write":1}}}}"#,
            r#"{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":5,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}}"#,
        ];
        let statuses: Vec<String> = events
            .iter()
            .filter_map(|line| parser.process_line(line))
            .collect();
        assert_eq!(statuses, vec!["Searching the web…", "Running a command…"]);
        assert_eq!(parser.final_text(), "Final answer");
        assert_eq!(parser.usage.input_tokens, 20);
        assert_eq!(parser.usage.output_tokens, 6);
    }

    #[test]
    fn ignores_malformed_noise_and_keeps_plain_fallback() {
        let mut parser = EventParser::new();
        assert!(parser.process_line("not json at all").is_none());
        assert!(parser.process_line("{broken").is_none());
        assert_eq!(parser.final_text(), "not json at all");
    }

    #[test]
    fn extracts_modern_and_legacy_error_shapes() {
        let modern = serde_json::json!({
            "type": "error",
            "error": { "type": "provider.no-route", "message": "Model unavailable: x/y" }
        });
        assert_eq!(
            extract_error_detail(&modern).as_deref(),
            Some("Model unavailable: x/y")
        );
        let legacy = serde_json::json!({
            "type": "error",
            "error": { "name": "ProviderAuthError", "data": { "message": "API key is missing" } }
        });
        assert_eq!(
            extract_error_detail(&legacy).as_deref(),
            Some("API key is missing")
        );
    }

    #[test]
    fn maps_errors_to_actionable_messages() {
        let auth = map_failure("Google Generative AI API key is missing.");
        assert_eq!(auth.code, "opencode");
        assert!(!auth.retryable);
        assert!(auth.message.contains("opencode auth"));

        let model = map_failure("Model unavailable: nonexistent/model");
        assert!(!model.retryable);
        assert!(model.message.contains("Set an OpenCode model"));

        let generic = map_failure("something broke");
        assert!(generic.retryable);
        assert!(generic.message.starts_with("OpenCode couldn't answer:"));
        assert_eq!(strip_ansi("\x1b[31merror\x1b[0m"), "error");
    }

    fn fake_command(dir: &Path) -> Command {
        let events = dir.join("events.jsonl");
        fs::write(
            &events,
            [
                r#"{"type":"tool_use","part":{"type":"tool","tool":"websearch"}}"#,
                r#"{"type":"text","part":{"type":"text","messageID":"m1","text":"Fake OpenCode answer"}}"#,
                r#"{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":7,"output":2,"reasoning":1,"cache":{"read":3,"write":0}}}}"#,
            ]
            .join("\n"),
        )
        .unwrap();

        #[cfg(windows)]
        {
            let script = dir.join("fake-opencode.cmd");
            fs::write(&script, "@echo off\r\ntype \"%~dp0events.jsonl\"\r\n").unwrap();
            let mut command = Command::new("cmd.exe");
            command.arg("/D").arg("/C").arg(&script);
            configure_command(command)
        }
        #[cfg(not(windows))]
        {
            let script = dir.join("fake-opencode.sh");
            fs::write(
                &script,
                "#!/bin/sh\ncat >/dev/null\ncat \"$(dirname \"$0\")/events.jsonl\"\n",
            )
            .unwrap();
            make_executable(&script);
            let command = Command::new(&script);
            configure_command(command)
        }
    }

    #[tokio::test]
    async fn runs_a_fake_cli_and_reads_events() {
        let dir = temp_dir("run");
        let command = fake_command(&dir);
        let token = CancellationToken::new();
        let mut statuses = Vec::new();
        let outcome = run_process(command, "Question".into(), "req-fake", &token, |status| {
            statuses.push(status.status)
        })
        .await
        .expect("fake run succeeds");
        assert_eq!(outcome.text, "Fake OpenCode answer");
        assert_eq!(outcome.usage, TokenUsage::new(10, 3));
        assert!(!outcome.cancelled);
        assert_eq!(statuses, vec!["Searching the web…"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancelled_token_kills_the_cli() {
        let dir = temp_dir("cancel");
        let command = fake_command(&dir);
        let token = CancellationToken::new();
        token.cancel();
        let outcome = run_process(command, "Question".into(), "req-cancel", &token, |_| {})
            .await
            .expect("cancelled run resolves");
        assert!(outcome.cancelled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn runs_cmd_shim_from_a_path_with_spaces() {
        let dir = temp_dir("cmd shim");
        fs::write(
            dir.join("events.jsonl"),
            r#"{"type":"text","part":{"type":"text","messageID":"m1","text":"Shim answer"}}"#,
        )
        .unwrap();
        let script = dir.join("opencode.cmd");
        fs::write(&script, "@echo off\r\ntype \"%~dp0events.jsonl\"\r\n").unwrap();
        let binary = OpenCodeBinary { path: script };
        let command = command_for(&binary, &Settings::default());
        let token = CancellationToken::new();
        let outcome = run_process(command, "Question".into(), "req-shim", &token, |_| {})
            .await
            .expect("cmd shim runs");
        assert_eq!(outcome.text, "Shim answer");
        let _ = fs::remove_dir_all(&dir);
    }
}
