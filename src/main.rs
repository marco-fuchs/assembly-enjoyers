//! The whole backend. It serves the page from `static/`, and one address, /api/chat: GET lists the chats, POST asks the model.
use std::{future::Future, sync::LazyLock, time::{Duration, Instant, SystemTime}};

use anyhow::{Context, Result, anyhow, bail};
use axum::{
    Json, Router,
    body::Bytes,
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions, types::Json as Jsonb};
use tokio::sync::OnceCell;
use tower_http::services::ServeDir;

fn setting(name: &str) -> Result<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty()).ok_or_else(|| anyhow!("The setting {name} is missing"))
}

#[derive(Serialize, Deserialize)]
struct Message {
    role: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

// One table: a row is one chat with all its messages. Connects on the first request, and creates the table if it is missing.
static POOL: OnceCell<PgPool> = OnceCell::const_new();
async fn db() -> Result<&'static PgPool> {
    POOL.get_or_try_init(|| async {
        let pool = PgPoolOptions::new().max_connections(5).connect(&setting("DATABASE_URL")?).await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS chats (id SERIAL PRIMARY KEY, title TEXT NOT NULL, messages JSONB NOT NULL)")
            .execute(&pool)
            .await?;
        Ok::<_, anyhow::Error>(pool)
    })
    .await
}

// Claude is offered only when CLAUDE_API_KEY is set. The first model is the standard one.
const CLAUDE_MODEL: &str = "claude-opus-5-5";
fn models() -> Result<Vec<String>> {
    let mut models = vec![setting("LLM_MODEL")?];
    if setting("CLAUDE_API_KEY").is_ok() {
        models.push(CLAUDE_MODEL.into());
    }
    Ok(models)
}

fn with_names(messages: &[Message]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| match &m.name {
            Some(name) if !name.is_empty() => json!({ "role": m.role, "content": format!("{name}: {}", m.content) }),
            _ => json!({ "role": m.role, "content": m.content }),
        })
        .collect()
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);

async fn ask_model(messages: &[Message], model: &str) -> Result<String> {
    if !models()?.iter().any(|m| m == model) {
        bail!("Unknown model {model}");
    }
    let prompt = std::fs::read_to_string("prompt.md").context("Cannot read prompt.md")?;
    if model == CLAUDE_MODEL {
        return ask_claude(&prompt, messages).await;
    }
    let mut all = vec![json!({ "role": "system", "content": prompt })];
    all.extend(with_names(messages));
    let response = HTTP
        .post(format!("{}/chat/completions", setting("LLM_BASE_URL")?))
        .bearer_auth(setting("LLM_API_KEY")?)
        .json(&json!({
            "model": model,
            "reasoning_effort": "none", // answer right away: a small model on a laptop thinks for a minute
            "messages": all,
        }))
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        bail!("The model answered with status {}: {}", status.as_u16(), response.text().await?);
    }
    let body: Value = response.json().await?;
    body["choices"][0]["message"]["content"].as_str().map(str::to_owned).ok_or_else(|| anyhow!("The model sent no answer: {body}"))
}

// Rust has no official Claude SDK, so this calls the Messages API directly.
async fn ask_claude(prompt: &str, messages: &[Message]) -> Result<String> {
    let request = HTTP
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", setting("CLAUDE_API_KEY")?)
        .header("anthropic-version", "2026-10-21")
        .header("anthropic-beta", "server-side-fallback-2026-07-01")
        .json(&json!({
            "model": CLAUDE_MODEL,
            "max_tokens": 16000,
            "output_config": { "effort": "low" }, // a chat answer, not a hard problem: answer quickly and cheaply
            "fallbacks": "default", // if Claude declines, the API retries on a fallback model in the same call
            "system": prompt,
            "messages": with_names(messages),
        }));
    // Like the official SDKs: try up to three times when the API is busy or cannot be reached
    let mut tries = 0;
    let response = loop {
        tries += 1;
        let result = request.try_clone().expect("a JSON body can be cloned").send().await;
        let busy = match &result {
            Ok(response) => response.status() == StatusCode::TOO_MANY_REQUESTS || response.status().is_server_error(),
            Err(error) => error.is_connect() || error.is_timeout(),
        };
        if !busy || tries == 3 {
            break result?;
        }
        tokio::time::sleep(Duration::from_millis(500 << tries)).await;
    };
    let status = response.status();
    if !status.is_success() {
        bail!("Claude answered with status {}: {}", status.as_u16(), response.text().await?);
    }
    let body: Value = response.json().await?;
    if body["stop_reason"] == "refusal" {
        bail!("Claude declined to answer this one");
    }
    let blocks = body["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    Ok(blocks.iter().filter(|block| block["type"] == "text").filter_map(|block| block["text"].as_str()).collect())
}

// Checks the access code, does the work, and writes one log line. Errors go back to the page as plain text.
async fn handle<Fut: Future<Output = Result<Value>>>(method: &Method, headers: &HeaderMap, work: impl FnOnce() -> Fut) -> Response {
    let started = Instant::now();
    let given = headers.get("X-Access-Code").and_then(|value| value.to_str().ok());
    let result = match setting("ACCESS_CODE") {
        Ok(code) if given == Some(code.as_str()) => work().await.map(|value| Json(value).into_response()),
        Ok(_) => Ok((StatusCode::UNAUTHORIZED, "Wrong access code").into_response()),
        Err(error) => Err(error),
    };
    let response = result.unwrap_or_else(|error| (StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")).into_response());
    println!(
        "{} {method} /api/chat status={} duration_ms={}",
        humantime::format_rfc3339_millis(SystemTime::now()),
        response.status().as_u16(),
        started.elapsed().as_millis()
    );
    response
}

async fn list(method: Method, headers: HeaderMap) -> Response {
    handle(&method, &headers, || async {
        let models = models()?; // what the drop-down on the page shows
        let chats: Jsonb<Value> = sqlx::query_scalar("SELECT COALESCE(json_agg(c ORDER BY c.id DESC), '[]') FROM chats c")
            .fetch_one(db().await?)
            .await?;
        Ok(json!({ "version": env!("CARGO_PKG_VERSION"), "models": models, "chats": chats.0 }))
    })
    .await
}

// Gets {"id": 2 or null, "name": "...", "message": "...", "model": "..."} and answers with the saved chat.
#[derive(Deserialize)]
struct Question {
    id: Option<i32>,
    name: Option<String>,
    message: String,
    model: Option<String>,
}

async fn ask(method: Method, headers: HeaderMap, body: Bytes) -> Response {
    handle(&method, &headers, || async move {
        let Question { id, name, message, model } = serde_json::from_slice(&body)?;
        let pool = db().await?;
        let mut messages: Vec<Message> = match id {
            Some(id) => {
                let saved: Option<Jsonb<Vec<Message>>> =
                    sqlx::query_scalar("SELECT messages FROM chats WHERE id = $1").bind(id).fetch_optional(pool).await?;
                saved.ok_or_else(|| anyhow!("There is no chat {id}"))?.0
            }
            None => vec![],
        };
        messages.push(Message { role: "user".into(), content: message.clone(), name });
        let model = match model.filter(|m| !m.is_empty()) {
            Some(model) => model,
            None => models()?.swap_remove(0),
        };
        let answer = Message { role: "assistant".into(), content: ask_model(&messages, &model).await?, name: None };
        let added = Jsonb(vec![messages.pop().expect("the question was just added"), answer]);
        let chat: Jsonb<Value> = match id {
            Some(id) => sqlx::query_scalar("UPDATE chats SET messages = messages || $2 WHERE id = $1 RETURNING to_jsonb(chats.*)").bind(id),
            None => sqlx::query_scalar("INSERT INTO chats (title, messages) VALUES ($1, $2) RETURNING to_jsonb(chats.*)")
                .bind(message.chars().take(60).collect::<String>()),
        }
        .bind(added)
        .fetch_one(pool)
        .await?;
        Ok(chat.0)
    })
    .await
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok(); // on your laptop, the settings come from .env
    let app = Router::new().route("/api/chat", get(list).post(ask)).fallback_service(ServeDir::new("static"));
    let port = std::env::var("PORT").unwrap_or_else(|_| "3000".into()); // hosts like Render choose the port
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    println!("Open http://localhost:{port}");
    axum::serve(listener, app).with_graceful_shutdown(stopped()).await?;
    Ok(())
}

// Stops cleanly with Ctrl + C, and when Docker or the host stops the container
async fn stopped() {
    #[cfg(unix)]
    {
        let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("can listen for signals");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await.ok();
}
