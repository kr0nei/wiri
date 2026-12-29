use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::llm::{build_system_prompt, AskActivity, AskEngine, AskError};
use crate::settings::Settings;
use crate::usage::TokenUsage;
use crate::{EVENT_ASK_ACTIVITY, EVENT_ASK_ENGINE};

/// Explicit override for unusual installs; otherwise PATH and the usual install folders are used.
pub const OPENCODE_ENV_OVERRIDE: &str = "WIRI_OPENCODE_PATH";
/// Agent configured by Wiri in its own OpenCode workspace. It can use tools and web search but
/// denies file-editing permissions.
pub const OPENCODE_AGENT: &str = "wiri";
const OPENCODE_WORKSPACE_DIR: &str = "opencode-workspace";
const OPENCODE_TIMEOUT: Duration = Duration::from_secs(300);
const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_STDERR_BYTES: u64 = 64 * 1024;
const MAX_DETAIL_CHARS: usize = 240;
const MAX_ACTIVITY_DETAIL_CHARS: usize = 180;
const MAX_MODEL_CHARS: usize = 200;

/// Project config for OpenCode v2. Wiri runs the CLI with its private workspace as the working
/// directory so this config is picked up without touching the user's own OpenCode files. Setting
/// `websearch.provider` to `random` skips OpenCode's interactive provider picker (which cannot be
/// answered by `opencode run` and otherwise makes web search fail with "Web search cancelled").
const WORKSPACE_CONFIG_V2: &str = r#"{
  "$schema": "https://opencode.ai/config.json",
  "websearch": {
    "provider": "random"
  },
  "agents": {
    "wiri": {
      "description": "Wiri research agent: tools and web search without file edits.",
      "mode": "primary",
      "system": "You are Wiri's research agent. Use the available tools and web search to answer accurately. You may read information and run tools, but never create, edit, delete, move, or rename files or folders, and never run shell commands that change files or system state. Return only the final answer for the user in Markdown.",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "allow" },
        { "action": "edit", "resource": "*", "effect": "deny" },
        { "action": "question", "resource": "*", "effect": "deny" },
        { "action": "opencode_api", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
"#;

/// Project config for OpenCode v1 (still used by some older installs).
const WORKSPACE_CONFIG_V1: &str = r#"{
  "$schema": "https://opencode.ai/config.json",
  "websearch": {
    "provider": "random"
  },
  "agent": {
    "wiri": {
      "description": "Wiri research agent: tools and web search without file edits.",
      "mode": "primary",
      "prompt": "You are Wiri's research agent. Use the available tools and web search to answer accurately. You may read information and run tools, but never create, edit, delete, move, or rename files or folders, and never run shell commands that change files or system state. Return only the final answer for the user in Markdown.",
      "permission": {
        "edit": "deny",
        "question": "deny",
        "opencode_api": "deny"
      }
    }
  }
}
"#;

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
    /// Model that generated the answer (resolved from the OpenCode session when available).
    pub model: Option<String>,
    /// OpenCode session id captured from the JSON event stream; used to look up the model.
    pub session_id: Option<String>,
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

fn command_with_args(binary: &OpenCodeBinary, args: &[String]) -> Command {
    #[cfg(windows)]
    if needs_cmd_shim(&binary.path) {
        // cmd.exe has its own quoting rules; raw_arg is required to wrap the whole /C line so
        // paths containing spaces keep working. Callers only pass validated/safe arguments.
        let mut command = Command::new("cmd.exe");
        command.args(["/D", "/V:OFF", "/S", "/C"]);
        let mut line = format!("\"{}\"", binary.path.display());
        for arg in args {
            line.push(' ');
            line.push_str(arg);
        }
        command.raw_arg(format!("\"{line}\""));
        return configure_command(command);
    }
    let mut command = Command::new(&binary.path);
    command.args(args);
    configure_command(command)
}

fn command_for(binary: &OpenCodeBinary, settings: &Settings) -> Command {
    command_with_args(binary, &build_args(settings))
}

fn valid_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 80
        && session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// Reads the actual model used for an OpenCode session from the local OpenCode API. The CLI's
/// JSONL output doesn't include model metadata, but session messages do.
async fn fetch_session_model(
    binary: &OpenCodeBinary,
    major: Option<u32>,
    workspace: &Path,
    session_id: &str,
) -> Option<String> {
    if major == Some(1) || !valid_session_id(session_id) {
        return None;
    }
    let args = vec![
        "api".to_string(),
        "get".to_string(),
        format!("/api/session/{session_id}/message"),
    ];
    let mut command = command_with_args(binary, &args);
    command.current_dir(workspace);
    let output = tokio::time::timeout(VERSION_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value: Value = serde_json::from_slice(&output.stdout).ok()?;
    format_session_model(&value)
}

fn format_session_model(value: &Value) -> Option<String> {
    let messages = value.get("data")?.as_array()?;
    let mut model: Option<String> = None;
    for message in messages {
        if message.get("type").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let Some(info) = message.get("model") else {
            continue;
        };
        let provider = info
            .get("providerID")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let id = info
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| info.get("modelID").and_then(Value::as_str))
            .unwrap_or("")
            .trim();
        if id.is_empty() {
            continue;
        }
        let full = if provider.is_empty() || id.starts_with(&format!("{provider}/")) {
            id.to_string()
        } else {
            format!("{provider}/{id}")
        };
        model = Some(truncate_detail(&full, MAX_MODEL_CHARS));
    }
    model
}

async fn resolve_model(
    binary: &OpenCodeBinary,
    major: Option<u32>,
    workspace: &Path,
    session_id: Option<&str>,
    settings: &Settings,
) -> Option<String> {
    let configured = settings.opencode_model.trim();
    if !configured.is_empty() {
        return Some(configured.to_string());
    }
    if let Some(session_id) = session_id {
        if let Some(model) = fetch_session_model(binary, major, workspace, session_id).await {
            return Some(model);
        }
    }
    Some("OpenCode default".to_string())
}

/// Returns the OpenCode major version for a binary, cached per path. Used to choose between the
/// v2 and v1 project config formats for Wiri's agent workspace.
async fn binary_major_version(binary: &OpenCodeBinary) -> Option<u32> {
    static VERSION_CACHE: OnceLock<Mutex<HashMap<PathBuf, Option<u32>>>> = OnceLock::new();
    let cache = VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(cached) = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&binary.path)
        .copied()
    {
        return cached;
    }

    let mut command = version_command(binary);
    let output = tokio::time::timeout(VERSION_TIMEOUT, command.output())
        .await
        .ok()
        .and_then(Result::ok);
    let major = output.and_then(|output| {
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        let text = if stdout.trim().is_empty() {
            stderr
        } else {
            stdout
        };
        parse_major_version(&text)
    });
    cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(binary.path.clone(), major);
    major
}

fn parse_major_version(text: &str) -> Option<u32> {
    text.split(|c: char| !c.is_ascii_digit())
        .find(|part| !part.is_empty())
        .and_then(|part| part.parse().ok())
}

fn version_command(binary: &OpenCodeBinary) -> Command {
    #[cfg(windows)]
    if needs_cmd_shim(&binary.path) {
        let mut command = Command::new("cmd.exe");
        command.args(["/D", "/V:OFF", "/S", "/C"]);
        let line = format!("\"{}\" --version", binary.path.display());
        command.raw_arg(format!("\"{line}\""));
        return configure_command(command);
    }
    let mut command = Command::new(&binary.path);
    command.arg("--version");
    configure_command(command)
}

fn workspace_config(major: Option<u32>) -> &'static str {
    if major == Some(1) {
        WORKSPACE_CONFIG_V1
    } else {
        WORKSPACE_CONFIG_V2
    }
}

fn ensure_workspace(app: &AppHandle, major: Option<u32>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Couldn't locate Wiri's app data folder: {err}"))?
        .join(OPENCODE_WORKSPACE_DIR);
    fs::create_dir_all(&dir)
        .map_err(|err| format!("Couldn't create OpenCode's Wiri workspace: {err}"))?;

    let config = workspace_config(major);
    let config_path = dir.join("opencode.json");
    let up_to_date = fs::read_to_string(&config_path)
        .map(|existing| existing == config)
        .unwrap_or(false);
    if !up_to_date {
        let tmp = dir.join("opencode.json.tmp");
        fs::write(&tmp, config)
            .map_err(|err| format!("Couldn't write OpenCode's Wiri workspace config: {err}"))?;
        if let Err(first) = fs::rename(&tmp, &config_path) {
            let _ = fs::remove_file(&config_path);
            fs::rename(&tmp, &config_path).map_err(|_| {
                let _ = fs::remove_file(&tmp);
                format!("Couldn't save OpenCode's Wiri workspace config: {first}")
            })?;
        }
    }
    Ok(dir)
}

/// Runs OpenCode for one Wiri question in its own workspace, using Wiri's custom `wiri` agent
/// (tools and web search allowed, file edits denied).
pub async fn run(
    app: &AppHandle,
    request_id: &str,
    prompt: &str,
    context: &[(String, String)],
    settings: &Settings,
    binary: &OpenCodeBinary,
    token: &CancellationToken,
) -> Result<RunOutcome, RunError> {
    let version = binary_major_version(binary).await;
    let workspace = ensure_workspace(app, version).map_err(|err| {
        RunError::Ask(AskError::new(
            "opencode",
            format!("Couldn't prepare OpenCode's Wiri workspace: {err}"),
            true,
        ))
    })?;
    let prompt_text = build_prompt(settings, prompt, context);
    let mut command = command_for(binary, settings);
    command.current_dir(&workspace);
    let mut outcome = run_process(
        command,
        prompt_text,
        request_id,
        token,
        |activity| {
            let _ = app.emit(EVENT_ASK_ACTIVITY, activity);
        },
        || {
            let _ = app.emit(
                EVENT_ASK_ENGINE,
                AskEngine {
                    request_id: request_id.to_string(),
                    engine: "opencode".to_string(),
                },
            );
        },
    )
    .await?;
    if !outcome.cancelled {
        outcome.model = resolve_model(
            binary,
            version,
            &workspace,
            outcome.session_id.as_deref(),
            settings,
        )
        .await;
    }
    Ok(outcome)
}

async fn run_process<F, S>(
    mut command: Command,
    prompt: String,
    request_id: &str,
    token: &CancellationToken,
    mut on_activity: F,
    on_started: S,
) -> Result<RunOutcome, RunError>
where
    F: FnMut(AskActivity),
    S: FnOnce(),
{
    let mut child = command
        .spawn()
        .map_err(|err| RunError::Unavailable(err.to_string()))?;
    on_started();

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
                        if let Some(activity) = parser.process_line(&line) {
                            on_activity(AskActivity {
                                request_id: request_id.to_string(),
                                id: activity.id,
                                tool: activity.tool,
                                label: activity.label,
                                detail: activity.detail,
                                status: activity.status,
                                duration_ms: activity.duration_ms,
                                error: activity.error,
                            });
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
            model: None,
            session_id: None,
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
    let session_id = parser.session_id.clone();
    let exit_ok = status.is_some_and(|status| status.success());
    let exit_code = status.and_then(|status| status.code());
    let mut outcome = finalize_run(parser, exit_ok, exit_code, &stderr_text)?;
    outcome.session_id = session_id;
    Ok(outcome)
}

fn finalize_run(
    parser: EventParser,
    exit_ok: bool,
    exit_code: Option<i32>,
    stderr_text: &str,
) -> Result<RunOutcome, RunError> {
    let text = parser.final_text();
    let has_answer = !text.trim().is_empty();
    let answered = has_answer && parser.finished_stop;

    // OpenCode runs can print a finished answer and then still emit an error event (for example
    // when an optional tool asked for input that a headless run cannot provide). Keep the answer
    // when the model completed with a stop step instead of discarding it.
    if let Some(error) = &parser.error {
        if !answered {
            return Err(RunError::Ask(map_failure(error)));
        }
    }

    if !has_answer {
        let detail = if !stderr_text.trim().is_empty() {
            tail_detail(stderr_text)
        } else if let Some(error) = &parser.error {
            error.clone()
        } else if !exit_ok {
            match exit_code {
                Some(code) => format!("opencode exited with status {code}"),
                None => "opencode exited unexpectedly".to_string(),
            }
        } else {
            String::new()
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

    if !exit_ok && !answered {
        let detail = if !stderr_text.trim().is_empty() {
            tail_detail(stderr_text)
        } else {
            match exit_code {
                Some(code) => format!("opencode exited with status {code}"),
                None => "opencode exited unexpectedly".to_string(),
            }
        };
        return Err(RunError::Ask(map_failure(&detail)));
    }

    Ok(RunOutcome {
        text,
        usage: parser.usage,
        cancelled: false,
        model: None,
        session_id: None,
    })
}

#[derive(Debug)]
struct EventParser {
    text: String,
    last_text_message: Option<String>,
    plain: String,
    usage: TokenUsage,
    error: Option<String>,
    finished_stop: bool,
    tool_count: u64,
    session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ToolActivity {
    id: String,
    tool: String,
    label: String,
    detail: String,
    status: String,
    duration_ms: Option<u64>,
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
            finished_stop: false,
            tool_count: 0,
            session_id: None,
        }
    }

    /// Parses one JSONL event line and returns an activity entry when a tool event arrives.
    fn process_line(&mut self, line: &str) -> Option<ToolActivity> {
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
        if let Some(session_id) = value.get("sessionID").and_then(Value::as_str) {
            if !session_id.is_empty() {
                self.session_id = Some(session_id.to_string());
            }
        }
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
                let state = part.get("state");
                let status = match state
                    .and_then(|state| state.get("status"))
                    .and_then(Value::as_str)
                    .unwrap_or("completed")
                {
                    "error" => "error",
                    "pending" | "running" => "running",
                    _ => "completed",
                };
                let null = Value::Null;
                let input = state.and_then(|state| state.get("input")).unwrap_or(&null);
                let error = state.and_then(tool_error);
                let id = part
                    .get("id")
                    .and_then(Value::as_str)
                    .or_else(|| part.get("callID").and_then(Value::as_str))
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        self.tool_count += 1;
                        format!("tool-{}", self.tool_count)
                    });
                let duration_ms = state.and_then(tool_duration_ms);
                Some(ToolActivity {
                    id,
                    tool: tool.to_string(),
                    label: tool_label(tool).to_string(),
                    detail: tool_detail(tool, input),
                    status: status.to_string(),
                    duration_ms,
                    error,
                })
            }
            "step_finish" => {
                if let Some(tokens) = part
                    .and_then(|part| part.get("tokens"))
                    .or_else(|| value.get("tokens"))
                {
                    self.add_usage(tokens);
                }
                let reason = part
                    .and_then(|part| part.get("reason"))
                    .and_then(Value::as_str)
                    .or_else(|| value.get("reason").and_then(Value::as_str));
                if matches!(reason, Some("stop") | Some("length")) {
                    self.finished_stop = true;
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

fn tool_label(tool: &str) -> &'static str {
    match tool {
        "websearch" | "web_search" => "Searching the web",
        "execute" | "code" => "Running code",
        "shell" | "bash" => "Running a command",
        "read" => "Reading a file",
        "webfetch" | "web_fetch" => "Reading a web page",
        "grep" | "glob" | "list" => "Searching files",
        "edit" | "write" | "patch" => "Editing files",
        "task" | "subagent" => "Running a helper agent",
        "todowrite" | "todo" => "Planning",
        _ => "Using a tool",
    }
}

fn input_str<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| {
        input
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
    })
}

fn code_preview(code: &str) -> String {
    let lines: Vec<&str> = code
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let Some(first) = lines.first() else {
        return String::new();
    };
    if lines.len() > 1 {
        format!("{first} …")
    } else {
        (*first).to_string()
    }
}

fn tool_detail(tool: &str, input: &Value) -> String {
    let raw = match tool {
        "websearch" | "web_search" => input_str(input, &["query"]).unwrap_or("").to_string(),
        "execute" | "code" => input_str(input, &["code"])
            .map(code_preview)
            .unwrap_or_default(),
        "shell" | "bash" => input_str(input, &["command"]).unwrap_or("").to_string(),
        "read" | "write" | "edit" => input_str(input, &["filePath", "path"])
            .unwrap_or("")
            .to_string(),
        "webfetch" | "web_fetch" => input_str(input, &["url"]).unwrap_or("").to_string(),
        "grep" => {
            let pattern = input_str(input, &["pattern"]).unwrap_or("");
            match input_str(input, &["path"]) {
                Some(path) if !pattern.is_empty() => format!("{pattern} in {path}"),
                _ => pattern.to_string(),
            }
        }
        "glob" => {
            let pattern = input_str(input, &["pattern"]).unwrap_or("");
            match input_str(input, &["path"]) {
                Some(path) if !pattern.is_empty() => format!("{pattern} in {path}"),
                _ => pattern.to_string(),
            }
        }
        "list" => input_str(input, &["path", "directory"])
            .unwrap_or("")
            .to_string(),
        "task" | "subagent" => input_str(input, &["description", "prompt"])
            .unwrap_or("")
            .to_string(),
        "patch" => input_str(input, &["patchText"]).unwrap_or("").to_string(),
        _ => input_str(
            input,
            &["description", "query", "command", "code", "url", "path"],
        )
        .unwrap_or("")
        .to_string(),
    };
    truncate_detail(&raw, MAX_ACTIVITY_DETAIL_CHARS)
}

fn tool_duration_ms(state: &Value) -> Option<u64> {
    let start = state.pointer("/time/start").and_then(Value::as_u64)?;
    let end = state.pointer("/time/end").and_then(Value::as_u64)?;
    Some(end.saturating_sub(start))
}

fn tool_error(state: &Value) -> Option<String> {
    let detail = extract_error_detail(state)?;
    let detail = truncate_detail(&detail, MAX_ACTIVITY_DETAIL_CHARS);
    if detail.is_empty() {
        None
    } else {
        Some(detail)
    }
}

fn truncate_detail(raw: &str, max_chars: usize) -> String {
    let stripped = strip_ansi(raw);
    let normalized = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = normalized.chars().take(max_chars).collect();
    if normalized.chars().count() > max_chars {
        out.push('…');
    }
    out.trim().to_string()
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
    truncate_detail(raw, MAX_DETAIL_CHARS)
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
    fn args_include_wiri_agent_and_optional_model() {
        let mut settings = Settings::default();
        assert_eq!(
            build_args(&settings),
            vec!["run", "--format", "json", "--agent", "wiri"]
        );
        settings.opencode_model = "  openrouter/anthropic/claude-sonnet-4  ".into();
        assert_eq!(
            build_args(&settings),
            vec![
                "run",
                "--format",
                "json",
                "--agent",
                "wiri",
                "--model",
                "openrouter/anthropic/claude-sonnet-4"
            ]
        );
    }

    #[test]
    fn workspace_configs_define_no_edit_wiri_agent_and_auto_websearch() {
        let v2: Value = serde_json::from_str(workspace_config(Some(2))).unwrap();
        assert_eq!(v2["websearch"]["provider"], "random");
        let agent = &v2["agents"]["wiri"];
        assert_eq!(agent["mode"], "primary");
        let permissions = agent["permissions"].as_array().unwrap();
        assert!(permissions
            .iter()
            .any(|rule| rule["action"] == "edit" && rule["effect"] == "deny"));
        assert!(agent["system"]
            .as_str()
            .unwrap()
            .contains("never create, edit"));

        let v1: Value = serde_json::from_str(workspace_config(Some(1))).unwrap();
        assert_eq!(v1["websearch"]["provider"], "random");
        assert_eq!(v1["agent"]["wiri"]["permission"]["edit"], "deny");
        assert_eq!(v1["agent"]["wiri"]["mode"], "primary");

        assert_eq!(parse_major_version("2.7.0\n"), Some(2));
        assert_eq!(parse_major_version("1.19.4"), Some(1));
        assert_eq!(parse_major_version("opencode v3.0.1"), Some(3));
        assert_eq!(parse_major_version("unknown"), None);
    }

    #[test]
    fn parses_json_events_text_tools_activity_and_usage() {
        let mut parser = EventParser::new();
        let events = [
            r#"{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start","messageID":"m1"}}"#,
            r#"{"type":"tool_use","part":{"type":"tool","id":"call_1","tool":"websearch","state":{"status":"completed","input":{"query":"coffee grinds"},"time":{"start":1000,"end":2200}}}}"#,
            r#"{"type":"text","part":{"type":"text","messageID":"m2","text":"Working note"}}"#,
            r#"{"type":"tool_use","part":{"type":"tool","callID":"call_2","tool":"execute","state":{"status":"error","input":{"code":"const r = await fetch('https://example.com');\nreturn r.status;"},"error":{"type":"unknown","message":"Web search cancelled"},"time":{"start":2200,"end":2450}}}}"#,
            r#"{"type":"text","part":{"type":"text","messageID":"m3","text":"Final answer"}}"#,
            r#"{"type":"step_finish","part":{"type":"step-finish","reason":"tool-calls","tokens":{"input":10,"output":2,"reasoning":3,"cache":{"read":4,"write":1}}}}"#,
            r#"{"type":"step_finish","part":{"type":"step-finish","reason":"stop","tokens":{"input":5,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}}"#,
        ];
        let activities: Vec<ToolActivity> = events
            .iter()
            .filter_map(|line| parser.process_line(line))
            .collect();
        assert_eq!(activities.len(), 2);
        assert_eq!(activities[0].id, "call_1");
        assert_eq!(activities[0].label, "Searching the web");
        assert_eq!(activities[0].detail, "coffee grinds");
        assert_eq!(activities[0].status, "completed");
        assert_eq!(activities[0].duration_ms, Some(1200));
        assert_eq!(activities[0].error, None);
        assert_eq!(activities[1].id, "call_2");
        assert_eq!(activities[1].label, "Running code");
        assert_eq!(
            activities[1].detail,
            "const r = await fetch('https://example.com'); …"
        );
        assert_eq!(activities[1].status, "error");
        assert_eq!(activities[1].duration_ms, Some(250));
        assert_eq!(activities[1].error.as_deref(), Some("Web search cancelled"));
        assert!(parser.finished_stop);
        assert_eq!(parser.final_text(), "Final answer");
        assert_eq!(parser.usage.input_tokens, 20);
        assert_eq!(parser.usage.output_tokens, 6);
        assert_eq!(parser.session_id.as_deref(), Some("ses_1"));
    }

    #[test]
    fn formats_model_from_session_messages() {
        let response = serde_json::json!({
            "data": [
                { "type": "user", "text": "hi" },
                { "type": "assistant", "model": { "id": "deepseek/deepseek-v4.1-flash-1214", "providerID": "openrouter" } },
                { "type": "assistant", "model": { "id": "deepseek-v4.1-flash-free", "providerID": "opencode" } }
            ]
        });
        assert_eq!(
            format_session_model(&response).as_deref(),
            Some("opencode/deepseek-v4.1-flash-free")
        );

        let prefixed = serde_json::json!({
            "data": [
                { "type": "assistant", "model": { "id": "deepseek/deepseek-v4.1-flash-1214", "providerID": "openrouter" } }
            ]
        });
        assert_eq!(
            format_session_model(&prefixed).as_deref(),
            Some("openrouter/deepseek/deepseek-v4.1-flash-1214")
        );
        assert!(format_session_model(&serde_json::json!({ "data": [] })).is_none());
        assert!(valid_session_id("ses_abc-123"));
        assert!(!valid_session_id("ses abc; rm -rf"));
    }

    #[test]
    fn final_answer_is_kept_when_a_trailing_error_follows_stop() {
        let mut parser = EventParser::new();
        parser.process_line(
            r#"{"type":"text","part":{"type":"text","messageID":"m1","text":"The finished answer"}}"#,
        );
        parser.process_line(
            r#"{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}"#,
        );
        parser.process_line(
            r#"{"type":"error","error":{"type":"unknown","message":"Cancelled a request for input this run cannot answer: Web Search"}}"#,
        );
        let outcome = finalize_run(parser, false, Some(1), "").expect("answer is kept");
        assert_eq!(outcome.text, "The finished answer");

        let mut failed = EventParser::new();
        failed.process_line(
            r#"{"type":"error","error":{"type":"unknown","message":"Model unavailable: x/y"}}"#,
        );
        let error = finalize_run(failed, false, Some(1), "").unwrap_err();
        match error {
            RunError::Ask(error) => assert!(error.message.contains("couldn't use its model")),
            RunError::Unavailable(message) => panic!("unexpected unavailable: {message}"),
        }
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
                r#"{"type":"tool_use","sessionID":"ses_fake","part":{"type":"tool","id":"call_fake","tool":"websearch","state":{"status":"completed","input":{"query":"coffee"},"time":{"start":1000,"end":2200}}}}"#,
                r#"{"type":"text","part":{"type":"text","messageID":"m1","text":"Fake OpenCode answer"}}"#,
                r#"{"type":"step_finish","part":{"type":"step-finish","reason":"stop","tokens":{"input":7,"output":2,"reasoning":1,"cache":{"read":3,"write":0}}}}"#,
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
        let mut activities = Vec::new();
        let mut started = false;
        let outcome = run_process(
            command,
            "Question".into(),
            "req-fake",
            &token,
            |activity| activities.push(activity),
            || started = true,
        )
        .await
        .expect("fake run succeeds");
        assert_eq!(outcome.text, "Fake OpenCode answer");
        assert_eq!(outcome.usage, TokenUsage::new(10, 3));
        assert!(!outcome.cancelled);
        assert_eq!(outcome.session_id.as_deref(), Some("ses_fake"));
        assert!(outcome.model.is_none());
        assert!(started);
        assert_eq!(activities.len(), 1);
        assert_eq!(activities[0].request_id, "req-fake");
        assert_eq!(activities[0].label, "Searching the web");
        assert_eq!(activities[0].detail, "coffee");
        assert_eq!(activities[0].duration_ms, Some(1200));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancelled_token_kills_the_cli() {
        let dir = temp_dir("cancel");
        let command = fake_command(&dir);
        let token = CancellationToken::new();
        token.cancel();
        let outcome = run_process(
            command,
            "Question".into(),
            "req-cancel",
            &token,
            |_| {},
            || {},
        )
        .await
        .expect("cancelled run resolves");
        assert!(outcome.cancelled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn version_command_reads_version_from_a_shim_with_spaces() {
        let dir = temp_dir("version shim");
        let script = dir.join("opencode.cmd");
        fs::write(&script, "@echo off\r\necho 2.7.0\r\n").unwrap();
        let binary = OpenCodeBinary { path: script };
        let output = version_command(&binary).output().await.unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert_eq!(parse_major_version(&stdout), Some(2));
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
        let outcome = run_process(
            command,
            "Question".into(),
            "req-shim",
            &token,
            |_| {},
            || {},
        )
        .await
        .expect("cmd shim runs");
        assert_eq!(outcome.text, "Shim answer");
        let _ = fs::remove_dir_all(&dir);
    }
}
