use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::timeout::TimeoutLayer;
use tracing::{info, warn};

use rust_etl_sidecar::mcp_handler::{handle_mcp_request, JsonRpcRequest, McpHttpOutcome};
use rust_etl_sidecar::profiler::{profile_file, ProfileOptions, ProfilerError};
use rust_etl_sidecar::sandbox_path::{resolve_turn_file, SandboxPathError};

const DEFAULT_PORT: u16 = 3020;
const REQUEST_TIMEOUT_SECS: u64 = 30;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct AppState {
    artifacts_dir: Arc<PathBuf>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileHttpRequest {
    turn_id: String,
    filename: String,
    max_sample_rows: Option<usize>,
    max_columns: Option<usize>,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: String,
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let artifacts_dir =
        std::env::var("ARTIFACTS_DIR").unwrap_or_else(|_| "/tmp/artifacts".to_string());
    let port = std::env::var("RUST_ETL_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);

    let state = AppState {
        artifacts_dir: Arc::new(PathBuf::from(artifacts_dir)),
    };

    let app = build_router(state);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!(%addr, "Starting rust-etl-sidecar HTTP/MCP server");

    if let Ok(listener) = tokio::net::TcpListener::bind(addr).await {
        if let Err(err) = axum::serve(listener, app).await {
            warn!(%err, "HTTP server terminated with error");
        }
    }
}

fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/profile", post(profile_handler))
        .route(
            "/mcp",
            post(mcp_post_handler)
                .get(method_not_allowed)
                .delete(method_not_allowed),
        )
        .layer(RequestBodyLimitLayer::new(MAX_BODY_BYTES))
        .layer(TimeoutLayer::new(Duration::from_secs(REQUEST_TIMEOUT_SECS)))
        .with_state(state)
}

async fn health_handler() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "rust-etl-sidecar",
    })
}

async fn method_not_allowed() -> StatusCode {
    StatusCode::METHOD_NOT_ALLOWED
}

async fn profile_handler(
    State(state): State<AppState>,
    Json(payload): Json<ProfileHttpRequest>,
) -> Response {
    let base_dir = Arc::clone(&state.artifacts_dir);
    let task_result = tokio::task::spawn_blocking(move || {
        let resolved = resolve_turn_file(&base_dir, &payload.turn_id, &payload.filename, true)
            .map_err(ProfileApiError::Sandbox)?;
        let options = ProfileOptions {
            max_sample_rows: payload.max_sample_rows,
            max_columns: payload.max_columns,
        };
        profile_file(&resolved, &options).map_err(ProfileApiError::Profiler)
    })
    .await;

    match task_result {
        Ok(Ok(summary)) => (StatusCode::OK, Json(summary)).into_response(),
        Ok(Err(err)) => err.into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ErrorBody {
                error: format!("Worker panic/join failure: {join_err}"),
            }),
        )
            .into_response(),
    }
}

async fn mcp_post_handler(
    State(state): State<AppState>,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let base_dir = Arc::clone(&state.artifacts_dir);
    let task_result = tokio::task::spawn_blocking(move || handle_mcp_request(&base_dir, req)).await;

    match task_result {
        Ok(McpHttpOutcome::Accepted) => StatusCode::ACCEPTED.into_response(),
        Ok(McpHttpOutcome::Response(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ErrorBody {
                error: format!("MCP execution failed: {join_err}"),
            }),
        )
            .into_response(),
    }
}

enum ProfileApiError {
    Sandbox(SandboxPathError),
    Profiler(ProfilerError),
}

impl IntoResponse for ProfileApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Sandbox(SandboxPathError::TraversalDetected) => (
                StatusCode::FORBIDDEN,
                SandboxPathError::TraversalDetected.to_string(),
            ),
            Self::Sandbox(
                err @ (SandboxPathError::InvalidTurnId | SandboxPathError::InvalidFilename),
            ) => (StatusCode::BAD_REQUEST, err.to_string()),
            Self::Sandbox(err @ SandboxPathError::IoError(_)) => {
                (StatusCode::NOT_FOUND, err.to_string())
            }
            Self::Profiler(err) => (StatusCode::UNPROCESSABLE_ENTITY, err.to_string()),
        };
        (status, Json(ErrorBody { error: message })).into_response()
    }
}
