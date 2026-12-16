use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::etl::{
    execute_query, execute_transform, EtlError, EtlExecutionResult, EtlQueryRequest,
    EtlTransformRequest,
};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Option<Value>,
    pub method: String,
    pub params: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct ToolCallParams {
    name: String,
    arguments: Option<Value>,
}

pub enum McpHttpOutcome {
    Accepted,
    Response(JsonRpcResponse),
}

pub fn handle_mcp_request(base_dir: &Path, req: JsonRpcRequest) -> McpHttpOutcome {
    let Some(id) = req.id else {
        return McpHttpOutcome::Accepted;
    };

    let response = match req.method.as_str() {
        "initialize" => ok_response(id, initialize_payload()),
        "ping" => ok_response(id, json!({})),
        "tools/list" => ok_response(id, tools_list_payload()),
        "tools/call" => handle_tools_call(base_dir, id, req.params),
        _ => err_response(id, -32601, format!("Method not found: {}", req.method)),
    };
    McpHttpOutcome::Response(response)
}

fn initialize_payload() -> Value {
    json!({
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "capabilities": { "tools": {} },
        "serverInfo": {
            "name": "rust-etl-sidecar",
            "version": env!("CARGO_PKG_VERSION")
        }
    })
}

fn tools_list_payload() -> Value {
    json!({
        "tools": [
            {
                "name": "etl_query",
                "description": "Chạy truy vấn DuckDB SQL chỉ đọc trên các file CSV/TSV/XLSX/XLS/JSON đã nạp sẵn từ /tmp/artifacts/{turnId}/. KHÔNG gọi read_csv_auto/read_json_auto (sandbox bật enable_external_access=false); hãy SELECT trực tiếp từ tên bảng trong `SqlTables` của `[ATTACHED_FILES]` hoặc `SHOW TABLES`.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "turnId": { "type": "string", "description": "ID của turn hội thoại" },
                        "sql": { "type": "string", "description": "Câu lệnh SELECT DuckDB SQL truy vấn trực tiếp các bảng đã nạp sẵn (hoặc SHOW TABLES), không dùng read_csv_auto" },
                        "files": { "type": "array", "items": { "type": "string" }, "description": "Danh sách file cần nạp (tùy chọn)" }
                    },
                    "required": ["turnId", "sql"]
                },
                "annotations": { "readOnlyHint": true, "destructiveHint": false }
            },
            {
                "name": "etl_transform",
                "description": "Chạy pipeline DuckDB SQL để chuẩn hóa/join nhiều bảng đã nạp sẵn trong /tmp/artifacts/{turnId}/, tự động xuất transformed_matrix.json (hỗ trợ outputMode='matrix_2d' kèm protectedFormulaColumns) và error_rows.csv (có source_file). KHÔNG gọi read_csv_auto/read_json_auto (enable_external_access=false); hãy SELECT từ `SqlTables` trong `[ATTACHED_FILES]`.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "turnId": { "type": "string", "description": "ID của turn hội thoại" },
                        "sql": { "type": "string", "description": "Câu lệnh SELECT trả về các dòng hợp lệ từ các bảng đã nạp sẵn (không dùng read_csv_auto)" },
                        "errorSql": { "type": "string", "description": "Câu lệnh SELECT trả về các dòng lỗi kèm cột source_file (tùy chọn)" },
                        "files": { "type": "array", "items": { "type": "string" } },
                        "outputMode": { "type": "string", "enum": ["objects", "matrix_2d"] },
                        "targetColumns": { "type": "array", "items": { "type": "string" } },
                        "protectedFormulaColumns": { "type": "array", "items": { "type": "integer" } },
                        "sourceFileLabel": { "type": "string" }
                    },
                    "required": ["turnId", "sql"]
                },
                "annotations": { "readOnlyHint": false, "destructiveHint": false }
            }
        ]
    })
}

fn handle_tools_call(base_dir: &Path, id: Value, params: Option<Value>) -> JsonRpcResponse {
    let parsed: ToolCallParams = match params.and_then(|p| serde_json::from_value(p).ok()) {
        Some(v) => v,
        None => return err_response(id, -32602, "Invalid tools/call params".to_string()),
    };

    let args = parsed.arguments.unwrap_or_else(|| json!({}));
    let outcome = match parsed.name.as_str() {
        "etl_query" => run_etl_query_tool(base_dir, args),
        "etl_transform" => run_etl_transform_tool(base_dir, args),
        other => return err_response(id, -32602, format!("Unknown ETL tool: {other}")),
    };

    match outcome {
        Ok(res) => match serde_json::to_string(&res) {
            Ok(text) => ok_response(
                id,
                json!({ "content": [{ "type": "text", "text": text }], "isError": false }),
            ),
            Err(e) => err_response(id, -32603, e.to_string()),
        },
        Err(err) => {
            let err_payload = json!({
                "exitCode": 1,
                "stdout": "",
                "stderr": err.to_string(),
                "timedOut": false
            });
            ok_response(
                id,
                json!({ "content": [{ "type": "text", "text": err_payload.to_string() }], "isError": true }),
            )
        }
    }
}

fn run_etl_query_tool(base_dir: &Path, args: Value) -> Result<EtlExecutionResult, EtlError> {
    let req: EtlQueryRequest =
        serde_json::from_value(args).map_err(|e| EtlError::InvalidRequest(e.to_string()))?;
    execute_query(base_dir, &req)
}

fn run_etl_transform_tool(base_dir: &Path, args: Value) -> Result<EtlExecutionResult, EtlError> {
    let req: EtlTransformRequest =
        serde_json::from_value(args).map_err(|e| EtlError::InvalidRequest(e.to_string()))?;
    execute_transform(base_dir, &req)
}

fn ok_response(id: Value, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id: Some(id),
        result: Some(result),
        error: None,
    }
}

fn err_response(id: Value, code: i32, message: String) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id: Some(id),
        result: None,
        error: Some(JsonRpcError { code, message }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn handles_initialize_notification_tools_list_and_unknown_tool() {
        let base = env::temp_dir();
        let notif = handle_mcp_request(
            &base,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: None,
                method: "notifications/initialized".into(),
                params: None,
            },
        );
        assert!(matches!(notif, McpHttpOutcome::Accepted));

        let list_out = handle_mcp_request(
            &base,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "tools/list".into(),
                params: None,
            },
        );
        let resp = match list_out {
            McpHttpOutcome::Response(r) => Some(r),
            McpHttpOutcome::Accepted => None,
        }
        .unwrap();
        let tools = resp.result.unwrap()["tools"].as_array().unwrap().clone();
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0]["name"], "etl_query");
        assert_eq!(tools[0]["annotations"]["readOnlyHint"], true);
        assert_eq!(tools[1]["name"], "etl_transform");
        assert_eq!(tools[1]["annotations"]["readOnlyHint"], false);

        let unknown = handle_mcp_request(
            &base,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: Some(json!({ "name": "unknown_tool", "arguments": {} })),
            },
        );
        let err_resp = match unknown {
            McpHttpOutcome::Response(r) => Some(r),
            McpHttpOutcome::Accepted => None,
        }
        .unwrap();
        assert_eq!(err_resp.error.unwrap().code, -32602);
    }
}
