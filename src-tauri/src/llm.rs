use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

use crate::secrets::{self, SecretError};
use crate::settings::{Provider, Settings, Verbosity};
use crate::state::AppState;
use crate::EVENT_ASK_CHUNK;

pub const OPENAI_ENDPOINT: &str = "https://api.openai.com/v1/chat/completions";
pub const ANTHROPIC_ENDPOINT: &str = "https://api.anthropic.com/v1/messages";
pub const ANTHROPIC_VERSION: &str = "2023-06-01";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_PROMPT_CHARS: usize = 12_000;
const MAX_REQUEST_ID_CHARS: usize = 80;
const MAX_ERROR_DETAIL_CHARS: usize = 240;
const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;
const MAX_SSE_BUFFER_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AskChunk {
    pub request_id: String,
    pub delta: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AskResult {
    pub request_id: String,
    pub text: String,
    pub cancelled: bool,
}

/// Structured error returned to the frontend so it can show a human-readable explanation,
/// a Retry button when appropriate, and a shortcut to Settings for configuration problems.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AskError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl AskError {
    pub fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable,
        }
    }
}

fn invalid_request(message: impl Into<String>) -> AskError {
    AskError::new("invalid_request", message, false)
}

fn invalid_response(message: impl Into<String>) -> AskError {
    AskError::new("invalid_response", message, false)
}

fn provider_subject(provider: Provider) -> &'static str {
    match provider {
        Provider::Openai => "OpenAI",
        Provider::Anthropic => "Anthropic",
        Provider::OpenaiCompatible => "The custom endpoint",
    }
}

fn key_owner(provider: Provider) -> &'static str {
    match provider {
        Provider::Openai => "OpenAI",
        Provider::Anthropic => "Anthropic",
        Provider::OpenaiCompatible => "custom endpoint",
    }
}

pub fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        // Never follow redirects with an Authorization header attached. API endpoints should
        // answer directly; a redirect almost always means a misconfigured base URL.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("Wiri/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| format!("Couldn't initialize the HTTP client: {err}"))
}

// ---------------------------------------------------------------------------------------------
// Prompt / request construction (pure, unit-tested)
// ---------------------------------------------------------------------------------------------

pub fn verbosity_instruction(verbosity: Verbosity) -> &'static str {
    match verbosity {
        Verbosity::Concise => {
            "Be concise. Lead with the answer, keep it short (a few sentences or a brief list), and leave out filler."
        }
        Verbosity::Balanced => {
            "Give a clear, well-structured answer. Use short paragraphs, lists, or code blocks when they help."
        }
        Verbosity::Detailed => {
            "Give a thorough, well-structured answer with useful context, examples, or steps where they add value."
        }
    }
}

/// Merges the user's optional system prompt with Wiri's verbosity guidance.
pub fn build_system_prompt(settings: &Settings) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let custom = settings.system_prompt.trim();
    if !custom.is_empty() {
        parts.push(custom);
    }
    parts.push(verbosity_instruction(settings.verbosity));
    parts.join("\n\n")
}

pub fn build_endpoint(provider: Provider, base_url: &str) -> Result<String, AskError> {
    match provider {
        Provider::Openai => Ok(OPENAI_ENDPOINT.to_string()),
        Provider::Anthropic => Ok(ANTHROPIC_ENDPOINT.to_string()),
        Provider::OpenaiCompatible => {
            let base = base_url.trim().trim_end_matches('/');
            if base.is_empty() {
                return Err(AskError::new(
                    "config",
                    "Add a base URL for the OpenAI-compatible provider in Settings.",
                    false,
                ));
            }
            if !(base.starts_with("http://") || base.starts_with("https://")) {
                return Err(AskError::new(
                    "config",
                    "The base URL must start with https:// or http://. Update it in Settings.",
                    false,
                ));
            }
            if base.ends_with("/chat/completions") {
                Ok(base.to_string())
            } else {
                Ok(format!("{base}/chat/completions"))
            }
        }
    }
}

pub fn build_request_body(
    provider: Provider,
    settings: &Settings,
    prompt: &str,
    stream: bool,
) -> Value {
    let system = build_system_prompt(settings);
    match provider {
        Provider::Openai | Provider::OpenaiCompatible => json!({
            "model": settings.model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": prompt }
            ],
            "temperature": settings.temperature,
            "stream": stream
        }),
        Provider::Anthropic => {
            let max_tokens = match settings.verbosity {
                Verbosity::Detailed => 4096,
                _ => 2048,
            };
            json!({
                "model": settings.model,
                "max_tokens": max_tokens,
                "system": system,
                "messages": [
                    { "role": "user", "content": prompt }
                ],
                "temperature": settings.temperature,
                "stream": stream
            })
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Response extraction
// ---------------------------------------------------------------------------------------------

fn content_to_text(content: &Value) -> Option<String> {
    match content {
        Value::String(text) => Some(text.clone()),
        Value::Array(parts) => {
            let mut out = String::new();
            for part in parts {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    out.push_str(text);
                } else if let Some(text) = part.get("content").and_then(Value::as_str) {
                    out.push_str(text);
                }
            }
            Some(out)
        }
        _ => None,
    }
}

pub fn extract_openai_text(value: &Value) -> Option<String> {
    value
        .pointer("/choices/0/message/content")
        .and_then(content_to_text)
}

pub fn extract_anthropic_text(value: &Value) -> Option<String> {
    let blocks = value.get("content")?.as_array()?;
    let mut out = String::new();
    for block in blocks {
        if block.get("type").and_then(Value::as_str) == Some("text") {
            if let Some(text) = block.get("text").and_then(Value::as_str) {
                out.push_str(text);
            }
        }
    }
    Some(out)
}

pub fn extract_response_text(provider: Provider, value: &Value) -> Option<String> {
    match provider {
        Provider::Openai | Provider::OpenaiCompatible => extract_openai_text(value),
        Provider::Anthropic => extract_anthropic_text(value),
    }
}

fn has_error_value(value: &Value) -> bool {
    match value.get("error") {
        None | Some(Value::Null) => false,
        Some(Value::String(text)) => !text.trim().is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
        Some(_) => true,
    }
}

fn error_detail_from_value(value: &Value) -> Option<String> {
    if let Some(detail) = value.pointer("/error/message").and_then(Value::as_str) {
        return Some(detail.to_string());
    }
    if let Some(detail) = value.get("error").and_then(Value::as_str) {
        return Some(detail.to_string());
    }
    if let Some(detail) = value.get("message").and_then(Value::as_str) {
        return Some(detail.to_string());
    }
    if let Some(detail) = value.get("detail").and_then(Value::as_str) {
        return Some(detail.to_string());
    }
    if let Some(detail) = value.pointer("/error/detail").and_then(Value::as_str) {
        return Some(detail.to_string());
    }
    None
}

fn sanitize_detail(raw: &str) -> String {
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = normalized.chars().take(MAX_ERROR_DETAIL_CHARS).collect();
    if normalized.chars().count() > MAX_ERROR_DETAIL_CHARS {
        out.push('…');
    }
    out.trim().to_string()
}

/// Extracts a concise, readable message from a provider error body (JSON or plain text).
pub fn extract_error_detail(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::String(text)) => sanitize_detail(&text),
        Ok(value) => error_detail_from_value(&value)
            .map(|detail| sanitize_detail(&detail))
            .unwrap_or_default(),
        Err(_) => {
            // Avoid surfacing raw HTML error pages from proxies or captive portals.
            if trimmed.starts_with('<') {
                String::new()
            } else {
                sanitize_detail(trimmed)
            }
        }
    }
}

fn append_detail(base: String, detail: &str) -> String {
    if detail.is_empty() {
        base
    } else {
        format!("{base} Details: {detail}")
    }
}

fn stream_error_from_value(value: &Value, provider: Provider) -> AskError {
    let detail = error_detail_from_value(value)
        .map(|detail| sanitize_detail(&detail))
        .unwrap_or_default();
    let lowered = detail.to_ascii_lowercase();
    let rate_limited = lowered.contains("rate limit")
        || lowered.contains("rate_limit")
        || lowered.contains("too many requests");
    let overloaded = lowered.contains("overloaded")
        || lowered.contains("temporarily unavailable")
        || lowered.contains("server_error");

    if rate_limited {
        AskError::new(
            "rate_limit",
            append_detail(
                format!(
                    "{} is rate-limiting requests right now. Wait a moment and try again.",
                    provider_subject(provider)
                ),
                &detail,
            ),
            true,
        )
    } else {
        AskError::new(
            "provider",
            append_detail(
                format!(
                    "{} reported an error while generating the response.",
                    provider_subject(provider)
                ),
                &detail,
            ),
            overloaded,
        )
    }
}

/// Maps an HTTP error status and its body to a human-readable error. API keys are never
/// included in the returned message.
pub fn map_status_error(status: StatusCode, body: &str, provider: Provider) -> AskError {
    let code = status.as_u16();
    let detail = extract_error_detail(body);
    let subject = provider_subject(provider);

    match code {
        401 | 403 => AskError::new(
            "auth",
            format!(
                "Your {} API key was rejected. Check the key in Settings.",
                key_owner(provider)
            ),
            false,
        ),
        408 => AskError::new(
            "timeout",
            format!("{subject} timed out before answering (HTTP 408). Try again."),
            true,
        ),
        429 => AskError::new(
            "rate_limit",
            append_detail(
                format!(
                    "{subject} is rate-limiting requests right now (HTTP 429). Wait a moment and try again."
                ),
                &detail,
            ),
            true,
        ),
        402 => AskError::new(
            "provider",
            append_detail(
                format!(
                    "{subject} reported a billing or credit problem (HTTP 402). Check your provider account."
                ),
                &detail,
            ),
            false,
        ),
        404 => {
            let extra = if provider == Provider::OpenaiCompatible {
                " and base URL"
            } else {
                ""
            };
            AskError::new(
                "provider",
                append_detail(
                    format!(
                        "{subject} couldn't find that model or endpoint (HTTP 404). Check the model name{extra} in Settings."
                    ),
                    &detail,
                ),
                false,
            )
        }
        400 | 422 => AskError::new(
            "provider",
            append_detail(
                format!("{subject} rejected the request (HTTP {code})."),
                &detail,
            ),
            false,
        ),
        300..=399 => AskError::new(
            "provider",
            format!(
                "{subject} redirected the request unexpectedly (HTTP {code}). Check the base URL in Settings."
            ),
            false,
        ),
        500..=599 => AskError::new(
            "provider",
            append_detail(
                format!("{subject} is having trouble right now (HTTP {code}). Try again in a moment."),
                &detail,
            ),
            true,
        ),
        _ => AskError::new(
            "provider",
            append_detail(
                format!("{subject} returned an unexpected error (HTTP {code})."),
                &detail,
            ),
            false,
        ),
    }
}

fn map_transport_error(err: &reqwest::Error, provider: Provider) -> AskError {
    if err.is_timeout() {
        return AskError::new(
            "timeout",
            format!(
                "{} took too long to respond. Check your connection and try again.",
                provider_subject(provider)
            ),
            true,
        );
    }
    if err.is_connect() {
        return AskError::new(
            "network",
            format!(
                "Couldn't connect to {}. Check your internet connection, base URL, or VPN, then try again.",
                provider.label()
            ),
            true,
        );
    }
    if err.is_body() || err.is_decode() {
        return AskError::new(
            "network",
            "The connection was interrupted while reading the response. Try again.",
            true,
        );
    }
    AskError::new(
        "network",
        format!(
            "Couldn't complete the request to {}. Check your connection and try again.",
            provider.label()
        ),
        true,
    )
}

pub fn parse_non_stream_body(provider: Provider, body: &str) -> Result<String, AskError> {
    let value: Value = serde_json::from_str(body.trim()).map_err(|_| {
        invalid_response(format!(
            "{} returned a response Wiri couldn't read. Check the model name and endpoint in Settings.",
            provider_subject(provider)
        ))
    })?;
    if has_error_value(&value) {
        return Err(stream_error_from_value(&value, provider));
    }
    let text = extract_response_text(provider, &value).unwrap_or_default();
    if text.trim().is_empty() {
        return Err(invalid_response(format!(
            "{} returned an empty or unexpected response. Check that the model name and endpoint are correct in Settings.",
            provider_subject(provider)
        )));
    }
    Ok(text)
}

// ---------------------------------------------------------------------------------------------
// SSE parsing
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

/// Incremental Server-Sent Events parser. Handles arbitrary network chunk boundaries, CRLF,
/// comments, multi-line `data:` fields and multi-byte UTF-8 split across chunks.
#[derive(Debug, Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    data_lines: Vec<String>,
    event: Option<String>,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(newline) = self.buffer.iter().position(|byte| *byte == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=newline).collect();
            line.pop(); // trailing '\n'
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line).into_owned();
            self.process_line(&line, &mut events);
        }
        if self.buffer.len() > MAX_SSE_BUFFER_BYTES {
            // A single unterminated line this large is never a valid provider event. Drop it
            // so a misbehaving endpoint can't grow memory without bound.
            self.buffer.clear();
        }
        events
    }

    /// Flushes any final line/event that wasn't followed by a blank line or newline.
    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut events = Vec::new();
        if !self.buffer.is_empty() {
            let bytes = std::mem::take(&mut self.buffer);
            let mut line = String::from_utf8_lossy(&bytes).into_owned();
            if line.ends_with('\r') {
                line.pop();
            }
            self.process_line(&line, &mut events);
        }
        self.dispatch(&mut events);
        events
    }

    fn process_line(&mut self, line: &str, events: &mut Vec<SseEvent>) {
        if line.is_empty() {
            self.dispatch(events);
            return;
        }
        if line.starts_with(':') {
            return; // comment / keep-alive
        }
        let (field, value) = match line.find(':') {
            Some(index) => {
                let value = &line[index + 1..];
                (&line[..index], value.strip_prefix(' ').unwrap_or(value))
            }
            None => (line, ""),
        };
        match field {
            "data" => self.data_lines.push(value.to_string()),
            "event" => self.event = Some(value.to_string()),
            _ => {} // id / retry are not needed for one-shot completions
        }
    }

    fn dispatch(&mut self, events: &mut Vec<SseEvent>) {
        if self.data_lines.is_empty() {
            self.event = None;
            return;
        }
        let data = std::mem::take(&mut self.data_lines).join("\n");
        let event = self.event.take();
        events.push(SseEvent { event, data });
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamDelta {
    Text(String),
    Done,
    Ignore,
}

fn unreadable_stream_error(provider: Provider) -> AskError {
    invalid_response(format!(
        "{} sent a response Wiri couldn't read. Try again, or check the model and base URL in Settings.",
        provider_subject(provider)
    ))
}

pub fn interpret_openai_sse(data: &str, provider: Provider) -> Result<StreamDelta, AskError> {
    let data = data.trim();
    if data.is_empty() {
        return Ok(StreamDelta::Ignore);
    }
    if data == "[DONE]" {
        return Ok(StreamDelta::Done);
    }
    let value: Value = serde_json::from_str(data).map_err(|_| unreadable_stream_error(provider))?;
    if has_error_value(&value) {
        return Err(stream_error_from_value(&value, provider));
    }
    let Some(choice) = value.pointer("/choices/0") else {
        // Usage-only or metadata chunks carry no choices.
        return Ok(StreamDelta::Ignore);
    };
    let text = choice
        .pointer("/delta/content")
        .and_then(content_to_text)
        .or_else(|| choice.pointer("/message/content").and_then(content_to_text))
        .unwrap_or_default();
    if text.is_empty() {
        Ok(StreamDelta::Ignore)
    } else {
        Ok(StreamDelta::Text(text))
    }
}

pub fn interpret_anthropic_sse(data: &str, provider: Provider) -> Result<StreamDelta, AskError> {
    let data = data.trim();
    if data.is_empty() {
        return Ok(StreamDelta::Ignore);
    }
    let value: Value = serde_json::from_str(data).map_err(|_| unreadable_stream_error(provider))?;
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "error" || has_error_value(&value) {
        return Err(stream_error_from_value(&value, provider));
    }
    match kind {
        "content_block_delta" => {
            let delta = value.get("delta");
            let delta_type = delta.and_then(|d| d.get("type")).and_then(Value::as_str);
            if delta_type == Some("text_delta") {
                let text = delta
                    .and_then(|d| d.get("text"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if text.is_empty() {
                    Ok(StreamDelta::Ignore)
                } else {
                    Ok(StreamDelta::Text(text.to_string()))
                }
            } else {
                // thinking_delta / input_json_delta are not part of the visible answer.
                Ok(StreamDelta::Ignore)
            }
        }
        "content_block_start" => {
            let block = value.get("content_block");
            let block_type = block.and_then(|b| b.get("type")).and_then(Value::as_str);
            let text = block
                .and_then(|b| b.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if block_type == Some("text") && !text.is_empty() {
                Ok(StreamDelta::Text(text.to_string()))
            } else {
                Ok(StreamDelta::Ignore)
            }
        }
        "message_stop" => Ok(StreamDelta::Done),
        // message_start, content_block_stop, message_delta, ping, and future event types.
        _ => Ok(StreamDelta::Ignore),
    }
}

fn apply_sse_event(provider: Provider, data: &str) -> Result<StreamDelta, AskError> {
    match provider {
        Provider::Openai | Provider::OpenaiCompatible => interpret_openai_sse(data, provider),
        Provider::Anthropic => interpret_anthropic_sse(data, provider),
    }
}

// ---------------------------------------------------------------------------------------------
// Network execution
// ---------------------------------------------------------------------------------------------

#[derive(Debug)]
struct Outcome {
    text: String,
    cancelled: bool,
}

impl Outcome {
    fn cancelled() -> Self {
        Self {
            text: String::new(),
            cancelled: true,
        }
    }
}

fn validate_request_id(request_id: &str) -> Result<(), AskError> {
    if request_id.is_empty()
        || request_id.len() > MAX_REQUEST_ID_CHARS
        || !request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(invalid_request("Invalid request identifier."));
    }
    Ok(())
}

fn validate_prompt(prompt: &str) -> Result<String, AskError> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err(invalid_request("Type a question first."));
    }
    if trimmed.chars().count() > MAX_PROMPT_CHARS {
        return Err(invalid_request(format!(
            "That question is too long (maximum {MAX_PROMPT_CHARS} characters). Try shortening it."
        )));
    }
    Ok(trimmed.to_string())
}

fn load_api_key(provider: Provider) -> Result<Option<String>, AskError> {
    match secrets::get_api_key(provider) {
        Ok(key) => Ok(key),
        Err(err) => {
            let message = match err {
                SecretError::Unavailable(message) => message,
                SecretError::Invalid(message) => message,
                SecretError::Backend(message) => {
                    format!("Couldn't access your saved API key ({message}). Try again or re-enter it in Settings.")
                }
            };
            Err(AskError::new("keyring", message, false))
        }
    }
}

fn missing_key_error(provider: Provider) -> AskError {
    AskError::new(
        "missing_key",
        format!(
            "No API key is saved for {}. Open Settings to add one.",
            provider.label()
        ),
        false,
    )
}

fn build_http_request(
    client: &Client,
    provider: Provider,
    settings: &Settings,
    prompt: &str,
    api_key: Option<&str>,
) -> Result<RequestBuilder, AskError> {
    let endpoint = build_endpoint(provider, &settings.base_url)?;
    let body = build_request_body(provider, settings, prompt, true);
    let builder = client
        .post(endpoint)
        .header(CONTENT_TYPE, "application/json")
        .header(ACCEPT, "text/event-stream")
        .json(&body);

    match provider {
        Provider::Openai | Provider::OpenaiCompatible => Ok(match api_key {
            Some(key) => builder.bearer_auth(key),
            None => builder,
        }),
        Provider::Anthropic => {
            let key = api_key.ok_or_else(|| missing_key_error(provider))?;
            Ok(builder
                .header("x-api-key", key)
                .header("anthropic-version", ANTHROPIC_VERSION))
        }
    }
}

async fn read_error_body(response: Response) -> String {
    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    while buffer.len() < MAX_ERROR_BODY_BYTES {
        match stream.next().await {
            Some(Ok(chunk)) => {
                let remaining = MAX_ERROR_BODY_BYTES - buffer.len();
                let take = remaining.min(chunk.len());
                buffer.extend_from_slice(&chunk[..take]);
                if take < chunk.len() {
                    break;
                }
            }
            _ => break,
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

fn finish_outcome(outcome: Outcome, provider: Provider) -> Result<Outcome, AskError> {
    if outcome.cancelled {
        return Ok(outcome);
    }
    if outcome.text.trim().is_empty() {
        return Err(invalid_response(format!(
            "{} returned an empty response. Try asking again or pick a different model.",
            provider_subject(provider)
        )));
    }
    Ok(outcome)
}

async fn stream_sse(
    app: &AppHandle,
    request_id: &str,
    provider: Provider,
    response: Response,
    token: &CancellationToken,
) -> Result<Outcome, AskError> {
    let mut parser = SseParser::new();
    let mut stream = response.bytes_stream();
    let mut full = String::new();
    let mut done = false;

    loop {
        let next = tokio::select! {
            _ = token.cancelled() => {
                return Ok(Outcome { text: full, cancelled: true });
            }
            next = stream.next() => next,
        };

        let events = match next {
            Some(Ok(bytes)) => parser.push(&bytes),
            Some(Err(err)) => return Err(map_transport_error(&err, provider)),
            None => {
                let events = parser.finish();
                for event in events {
                    if done {
                        break;
                    }
                    match apply_sse_event(provider, &event.data)? {
                        StreamDelta::Text(delta) => {
                            full.push_str(&delta);
                            let _ = app.emit(
                                EVENT_ASK_CHUNK,
                                AskChunk {
                                    request_id: request_id.to_string(),
                                    delta,
                                },
                            );
                        }
                        StreamDelta::Done => done = true,
                        StreamDelta::Ignore => {}
                    }
                }
                break;
            }
        };

        for event in events {
            match apply_sse_event(provider, &event.data)? {
                StreamDelta::Text(delta) => {
                    full.push_str(&delta);
                    let _ = app.emit(
                        EVENT_ASK_CHUNK,
                        AskChunk {
                            request_id: request_id.to_string(),
                            delta,
                        },
                    );
                }
                StreamDelta::Done => {
                    done = true;
                    break;
                }
                StreamDelta::Ignore => {}
            }
        }
        if done {
            break;
        }
    }

    Ok(Outcome {
        text: full,
        cancelled: false,
    })
}

fn parse_full_sse(
    app: Option<&AppHandle>,
    request_id: Option<&str>,
    provider: Provider,
    body: &str,
) -> Result<String, AskError> {
    let mut parser = SseParser::new();
    let mut events = parser.push(body.as_bytes());
    events.extend(parser.finish());

    let mut full = String::new();
    for event in events {
        match apply_sse_event(provider, &event.data)? {
            StreamDelta::Text(delta) => {
                full.push_str(&delta);
                if let (Some(app), Some(request_id)) = (app, request_id) {
                    let _ = app.emit(
                        EVENT_ASK_CHUNK,
                        AskChunk {
                            request_id: request_id.to_string(),
                            delta,
                        },
                    );
                }
            }
            StreamDelta::Done => break,
            StreamDelta::Ignore => {}
        }
    }
    Ok(full)
}

async fn run_ask(
    app: &AppHandle,
    state: &AppState,
    request_id: &str,
    prompt: &str,
    settings: &Settings,
    api_key: Option<&str>,
    token: &CancellationToken,
) -> Result<Outcome, AskError> {
    let provider = settings.provider;
    let request = build_http_request(&state.http, provider, settings, prompt, api_key)?;

    let response = tokio::select! {
        _ = token.cancelled() => return Ok(Outcome::cancelled()),
        response = request.send() => response.map_err(|err| map_transport_error(&err, provider))?,
    };

    let status = response.status();
    if !status.is_success() {
        let body = tokio::select! {
            _ = token.cancelled() => return Ok(Outcome::cancelled()),
            body = read_error_body(response) => body,
        };
        return Err(map_status_error(status, &body, provider));
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if content_type.contains("text/event-stream") {
        let outcome = stream_sse(app, request_id, provider, response, token).await?;
        return finish_outcome(outcome, provider);
    }

    // Some OpenAI-compatible servers ignore `stream: true` and return plain JSON. Read the
    // whole body and detect its format instead of assuming SSE.
    let body = tokio::select! {
        _ = token.cancelled() => return Ok(Outcome::cancelled()),
        body = response.text() => body.map_err(|err| map_transport_error(&err, provider))?,
    };

    let trimmed = body.trim_start();
    if !content_type.contains("json")
        && (trimmed.starts_with("data:") || trimmed.starts_with("event:"))
    {
        let outcome = Outcome {
            text: parse_full_sse(Some(app), Some(request_id), provider, &body)?,
            cancelled: false,
        };
        return finish_outcome(outcome, provider);
    }

    let text = parse_non_stream_body(provider, &body)?;
    Ok(Outcome {
        text,
        cancelled: false,
    })
}

/// Runs a completion. Chunks are streamed to the frontend as `ask-chunk` events; the command
/// resolves with the full text once the provider finishes. Cancellation resolves with
/// `cancelled: true` instead of an error.
pub async fn ask(
    app: AppHandle,
    state: &AppState,
    request_id: String,
    prompt: String,
) -> Result<AskResult, AskError> {
    validate_request_id(&request_id)?;
    let prompt = validate_prompt(&prompt)?;
    let settings = state.settings();

    let api_key = load_api_key(settings.provider)?;
    if api_key.is_none() && settings.provider != Provider::OpenaiCompatible {
        return Err(missing_key_error(settings.provider));
    }

    let token = state.begin_request(&request_id);
    let result = run_ask(
        &app,
        state,
        &request_id,
        &prompt,
        &settings,
        api_key.as_deref(),
        &token,
    )
    .await;
    state.finish_request(&request_id);

    match result {
        Ok(outcome) => {
            if !outcome.cancelled {
                // History is a convenience layer: a disk error must never discard a good answer.
                if let Err(err) = state.record_history(&request_id, &prompt, &outcome.text) {
                    eprintln!("[wiri] Couldn't save answer to history: {err}");
                }
            }
            Ok(AskResult {
                request_id,
                text: outcome.text,
                cancelled: outcome.cancelled,
            })
        }
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_settings(provider: Provider) -> Settings {
        Settings {
            provider,
            model: "test-model".into(),
            base_url: "https://example.com/v1/".into(),
            system_prompt: "You are terse.".into(),
            verbosity: Verbosity::Balanced,
            temperature: 0.3,
            ..Settings::default()
        }
    }

    // --- prompt & request construction -------------------------------------------------------

    #[test]
    fn system_prompt_combines_custom_text_and_verbosity() {
        let mut settings = sample_settings(Provider::Openai);
        let balanced = build_system_prompt(&settings);
        assert!(balanced.starts_with("You are terse.\n\n"));
        assert!(balanced.contains("well-structured"));

        settings.verbosity = Verbosity::Concise;
        let concise = build_system_prompt(&settings);
        assert!(concise.contains("Be concise"));

        settings.system_prompt = "   ".into();
        let only_verbosity = build_system_prompt(&settings);
        assert!(only_verbosity.starts_with("Be concise"));
        assert!(!only_verbosity.starts_with('\n'));
    }

    #[test]
    fn endpoints_are_built_for_each_provider() {
        assert_eq!(
            build_endpoint(Provider::Openai, "ignored").unwrap(),
            OPENAI_ENDPOINT
        );
        assert_eq!(
            build_endpoint(Provider::Anthropic, "ignored").unwrap(),
            ANTHROPIC_ENDPOINT
        );
        assert_eq!(
            build_endpoint(Provider::OpenaiCompatible, "https://example.com/v1/").unwrap(),
            "https://example.com/v1/chat/completions"
        );
        assert_eq!(
            build_endpoint(Provider::OpenaiCompatible, "http://localhost:11434/v1").unwrap(),
            "http://localhost:11434/v1/chat/completions"
        );
        assert_eq!(
            build_endpoint(
                Provider::OpenaiCompatible,
                "https://example.com/openai/v1/chat/completions"
            )
            .unwrap(),
            "https://example.com/openai/v1/chat/completions"
        );
        assert_eq!(
            build_endpoint(Provider::OpenaiCompatible, "")
                .unwrap_err()
                .code,
            "config"
        );
        assert_eq!(
            build_endpoint(Provider::OpenaiCompatible, "ftp://example.com")
                .unwrap_err()
                .code,
            "config"
        );
    }

    #[test]
    fn openai_request_body_has_system_and_user_messages() {
        let settings = sample_settings(Provider::Openai);
        let body = build_request_body(Provider::Openai, &settings, "Hello?", true);
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["stream"], true);
        assert_eq!(body["messages"][0]["role"], "system");
        assert!(body["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("You are terse."));
        assert_eq!(body["messages"][1]["role"], "user");
        assert_eq!(body["messages"][1]["content"], "Hello?");
        assert!((body["temperature"].as_f64().unwrap() - 0.3).abs() < 1e-6);

        let non_stream = build_request_body(Provider::Openai, &settings, "Hi", false);
        assert_eq!(non_stream["stream"], false);
    }

    #[test]
    fn anthropic_request_body_uses_system_field_and_max_tokens() {
        let mut settings = sample_settings(Provider::Anthropic);
        let body = build_request_body(Provider::Anthropic, &settings, "Hello?", true);
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["max_tokens"], 2048);
        assert_eq!(body["messages"][0]["content"], "Hello?");
        assert!(body["system"].as_str().unwrap().contains("You are terse."));
        assert!(body.get("messages").unwrap().as_array().unwrap().len() == 1);

        settings.verbosity = Verbosity::Detailed;
        let detailed = build_request_body(Provider::Anthropic, &settings, "Hello?", true);
        assert_eq!(detailed["max_tokens"], 4096);
    }

    // --- response extraction -----------------------------------------------------------------

    #[test]
    fn extracts_openai_non_stream_text() {
        let value = json!({
            "choices": [{ "message": { "role": "assistant", "content": "Hello there" } }]
        });
        assert_eq!(extract_openai_text(&value).as_deref(), Some("Hello there"));

        let parts = json!({
            "choices": [{ "message": { "content": [
                { "type": "text", "text": "Part one. " },
                { "type": "text", "text": "Part two." }
            ] } }]
        });
        assert_eq!(
            extract_openai_text(&parts).as_deref(),
            Some("Part one. Part two.")
        );
        assert_eq!(extract_openai_text(&json!({})), None);
        assert_eq!(
            extract_response_text(Provider::OpenaiCompatible, &parts).as_deref(),
            Some("Part one. Part two.")
        );
    }

    #[test]
    fn extracts_anthropic_non_stream_text() {
        let value = json!({
            "content": [
                { "type": "thinking", "thinking": "hidden" },
                { "type": "text", "text": "First. " },
                { "type": "text", "text": "Second." }
            ]
        });
        assert_eq!(
            extract_anthropic_text(&value).as_deref(),
            Some("First. Second.")
        );
        assert_eq!(
            extract_anthropic_text(&json!({ "content": [] })).as_deref(),
            Some("")
        );
        assert_eq!(extract_anthropic_text(&json!({})), None);
    }

    #[test]
    fn parses_non_stream_bodies_and_provider_errors() {
        let body = r#"{"choices":[{"message":{"content":"Hi!"}}]}"#;
        assert_eq!(
            parse_non_stream_body(Provider::Openai, body).unwrap(),
            "Hi!"
        );

        let anthropic = r#"{"content":[{"type":"text","text":"Hi!"}]}"#;
        assert_eq!(
            parse_non_stream_body(Provider::Anthropic, anthropic).unwrap(),
            "Hi!"
        );

        let empty = r#"{"choices":[{"message":{"content":""}}]}"#;
        let err = parse_non_stream_body(Provider::Openai, empty).unwrap_err();
        assert_eq!(err.code, "invalid_response");

        let error_body = r#"{"error":{"message":"Invalid model"}}"#;
        let err = parse_non_stream_body(Provider::Openai, error_body).unwrap_err();
        assert_eq!(err.code, "provider");
        assert!(err.message.contains("Invalid model"));

        assert_eq!(
            parse_non_stream_body(Provider::Openai, "<html>bad gateway</html>")
                .unwrap_err()
                .code,
            "invalid_response"
        );
    }

    // --- SSE parser --------------------------------------------------------------------------

    #[test]
    fn sse_parser_handles_split_chunks_crlf_and_comments() {
        let mut parser = SseParser::new();
        let mut events = parser.push(b": keep-alive\r\n\r\ndata: {\"a\":");
        assert!(events.is_empty());
        events.extend(parser.push(b" 1}\r\n\r\ndata: second"));
        assert_eq!(
            events,
            vec![SseEvent {
                event: None,
                data: "{\"a\": 1}".into()
            }]
        );
        events = parser.push(b" line\n\n");
        assert_eq!(
            events,
            vec![SseEvent {
                event: None,
                data: "second line".into()
            }]
        );
    }

    #[test]
    fn sse_parser_handles_event_field_and_multiline_data() {
        let mut parser = SseParser::new();
        let events = parser.push(b"event: content_block_delta\ndata: line one\ndata: line two\n\n");
        assert_eq!(
            events,
            vec![SseEvent {
                event: Some("content_block_delta".into()),
                data: "line one\nline two".into()
            }]
        );
    }

    #[test]
    fn sse_parser_preserves_multibyte_text_split_across_chunks() {
        let mut parser = SseParser::new();
        let payload = "data: héllo 👋\n\n".as_bytes();
        // Split inside the multi-byte emoji.
        let cut = payload.len() - 7;
        let mut events = parser.push(&payload[..cut]);
        assert!(events.is_empty());
        events.extend(parser.push(&payload[cut..]));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "héllo 👋");
    }

    #[test]
    fn sse_parser_finishes_without_trailing_blank_line() {
        let mut parser = SseParser::new();
        assert!(parser.push(b"data: last event").is_empty());
        let events = parser.finish();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "last event");
        assert!(parser.finish().is_empty());
    }

    #[test]
    fn parses_multiple_openai_deltas_in_one_chunk() {
        let mut parser = SseParser::new();
        let chunk = b"data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\ndata: [DONE]\n\n";
        let events = parser.push(chunk);
        let deltas: Vec<StreamDelta> = events
            .iter()
            .map(|event| interpret_openai_sse(&event.data, Provider::Openai).unwrap())
            .collect();
        assert_eq!(
            deltas,
            vec![
                StreamDelta::Ignore,
                StreamDelta::Text("Hel".into()),
                StreamDelta::Text("lo".into()),
                StreamDelta::Done,
            ]
        );
    }

    // --- streaming interpreters --------------------------------------------------------------

    #[test]
    fn interprets_openai_sse_variants() {
        assert_eq!(
            interpret_openai_sse("[DONE]", Provider::Openai).unwrap(),
            StreamDelta::Done
        );
        assert_eq!(
            interpret_openai_sse("", Provider::Openai).unwrap(),
            StreamDelta::Ignore
        );
        assert_eq!(
            interpret_openai_sse(
                r#"{"choices":[{"delta":{"content":null},"finish_reason":"stop"}]}"#,
                Provider::Openai
            )
            .unwrap(),
            StreamDelta::Ignore
        );
        assert_eq!(
            interpret_openai_sse(
                r#"{"choices":[{"delta":{"content":"héllo"}}]}"#,
                Provider::OpenaiCompatible
            )
            .unwrap(),
            StreamDelta::Text("héllo".into())
        );
        // A 200-OK stream can still carry an error object from some compatible endpoints.
        let err = interpret_openai_sse(
            r#"{"error":{"message":"Rate limit exceeded for requests"}}"#,
            Provider::OpenaiCompatible,
        )
        .unwrap_err();
        assert_eq!(err.code, "rate_limit");
        assert!(err.retryable);
        assert!(err.message.contains("custom endpoint"));

        let err = interpret_openai_sse("not json", Provider::Openai).unwrap_err();
        assert_eq!(err.code, "invalid_response");
    }

    #[test]
    fn interprets_anthropic_sse_variants() {
        let events = [
            (
                r#"{"type":"message_start","message":{"id":"msg_1"}}"#,
                StreamDelta::Ignore,
            ),
            (
                r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
                StreamDelta::Ignore,
            ),
            (
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}"#,
                StreamDelta::Ignore,
            ),
            (
                r#"{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}"#,
                StreamDelta::Text("Hello".into()),
            ),
            (
                r#"{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":" world"}}"#,
                StreamDelta::Text(" world".into()),
            ),
            (
                r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#,
                StreamDelta::Ignore,
            ),
            (r#"{"type":"message_stop"}"#, StreamDelta::Done),
        ];
        for (data, expected) in events {
            assert_eq!(
                interpret_anthropic_sse(data, Provider::Anthropic).unwrap(),
                expected,
                "for {data}"
            );
        }

        let err = interpret_anthropic_sse(
            r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
            Provider::Anthropic,
        )
        .unwrap_err();
        assert_eq!(err.code, "provider");
        assert!(err.retryable);
        assert!(err.message.contains("Overloaded"));

        let err = interpret_anthropic_sse(
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"unterminated}}"#,
            Provider::Anthropic,
        )
        .unwrap_err();
        assert_eq!(err.code, "invalid_response");
    }

    // --- HTTP error mapping ------------------------------------------------------------------

    #[test]
    fn maps_http_errors_to_human_readable_messages() {
        let auth = map_status_error(
            StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"Incorrect API key provided: sk-secret-key"}}"#,
            Provider::Openai,
        );
        assert_eq!(auth.code, "auth");
        assert!(!auth.retryable);
        assert!(auth.message.contains("API key was rejected"));
        // The provider's raw 401 detail is deliberately not surfaced.
        assert!(!auth.message.contains("sk-secret-key"));

        let rate = map_status_error(
            StatusCode::TOO_MANY_REQUESTS,
            r#"{"error":{"message":"Rate limit reached for gpt-4.1-mini"}}"#,
            Provider::Openai,
        );
        assert_eq!(rate.code, "rate_limit");
        assert!(rate.retryable);
        assert!(rate.message.contains("Rate limit reached"));

        let server = map_status_error(StatusCode::BAD_GATEWAY, "", Provider::Anthropic);
        assert_eq!(server.code, "provider");
        assert!(server.retryable);
        assert!(server.message.contains("HTTP 502"));

        let not_found = map_status_error(StatusCode::NOT_FOUND, "", Provider::OpenaiCompatible);
        assert_eq!(not_found.code, "provider");
        assert!(!not_found.retryable);
        assert!(not_found.message.contains("base URL"));

        let bad_request = map_status_error(
            StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"Invalid model name"}}"#,
            Provider::Anthropic,
        );
        assert_eq!(bad_request.code, "provider");
        assert!(!bad_request.retryable);
        assert!(bad_request.message.contains("Invalid model name"));

        let redirect = map_status_error(StatusCode::FOUND, "", Provider::Openai);
        assert_eq!(redirect.code, "provider");
        assert!(redirect.message.contains("redirected"));

        let timeout = map_status_error(StatusCode::REQUEST_TIMEOUT, "", Provider::Openai);
        assert_eq!(timeout.code, "timeout");
        assert!(timeout.retryable);
    }

    #[test]
    fn extracts_error_details_from_various_shapes() {
        assert_eq!(
            extract_error_detail(r#"{"error":{"message":"  Bad\n model  "}}"#),
            "Bad model"
        );
        assert_eq!(
            extract_error_detail(r#"{"error":"Quota exceeded"}"#),
            "Quota exceeded"
        );
        assert_eq!(extract_error_detail(r#"{"message":"Nope"}"#), "Nope");
        assert_eq!(
            extract_error_detail(r#"{"detail":"Missing field"}"#),
            "Missing field"
        );
        assert_eq!(
            extract_error_detail("plain text failure"),
            "plain text failure"
        );
        assert_eq!(
            extract_error_detail("<html><body>502 Bad Gateway</body></html>"),
            ""
        );
        assert_eq!(extract_error_detail(""), "");

        let long = "x".repeat(MAX_ERROR_DETAIL_CHARS + 50);
        let sanitized = extract_error_detail(&format!(r#"{{"error":"{long}"}}"#));
        assert_eq!(sanitized.chars().count(), MAX_ERROR_DETAIL_CHARS + 1);
        assert!(sanitized.ends_with('…'));
    }

    // --- validation --------------------------------------------------------------------------

    #[test]
    fn validates_prompts_and_request_ids() {
        assert_eq!(validate_prompt("  hello  ").unwrap(), "hello");
        assert_eq!(validate_prompt("   ").unwrap_err().code, "invalid_request");
        let too_long = "a".repeat(MAX_PROMPT_CHARS + 1);
        assert_eq!(
            validate_prompt(&too_long).unwrap_err().code,
            "invalid_request"
        );
        assert!(validate_prompt(&"a".repeat(MAX_PROMPT_CHARS)).is_ok());

        assert!(validate_request_id("req-1_abc").is_ok());
        for bad in [
            "",
            "has space",
            "slash/inside",
            "é",
            &"a".repeat(MAX_REQUEST_ID_CHARS + 1),
        ] {
            assert!(
                validate_request_id(bad).is_err(),
                "expected {bad:?} to fail"
            );
        }
    }

    #[test]
    fn ask_error_serializes_as_camel_case_for_the_frontend() {
        let error = AskError::new("missing_key", "Add a key", false);
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(
            json,
            json!({ "code": "missing_key", "message": "Add a key", "retryable": false })
        );
    }
}
