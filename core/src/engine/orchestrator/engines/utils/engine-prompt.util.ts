// Thông báo dùng chung của các execution engine (single agent, pipeline, dynamic supervisor).
import {
  ELICITATION_FOLLOWUP_HEADER,
  ELICITATION_FOLLOWUP_INSTRUCTIONS,
  HITL_ARTIFACTS_HEADER,
  HITL_ARTIFACTS_INSTRUCTION,
  LLM_ELICITATION_RESUME_HEADER,
  LLM_ELICITATION_RESUME_INSTRUCTIONS,
  EStepExecutionStatus,
} from '@agent/core/constants';
import type { ToolCallTraceDto } from '../../../../contracts/dtos/react-loop.dto';
import type {
  ElicitationSpec,
  PendingElicitationRequest,
} from '../../../../contracts/engine/elicitation.types';

// Số ký tự tối đa của kết quả tool đưa vào prompt tiếp tục sau khi duyệt.
const FOLLOW_UP_RESULT_MAX_CHARS = 1500;
const PRIOR_STEP_PREVIEW_MAX_CHARS = 1200;
const PRIOR_STEP_HEAD_CHARS = 400;
const PRIOR_STEP_TAIL_CHARS = 750;
const PRIOR_ARTIFACTS_MAX_CHARS = 900;

function compactHeadTail(
  text: string,
  maxChars: number,
  headChars: number,
  tailChars: number,
): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - headChars - tailChars;
  return `${text.slice(0, headChars)} ...[cắt ${omitted} ký tự]... ${text.slice(-tailChars)}`;
}

function formatPriorStepPreview(rawPreview: string | undefined): string {
  const trimmed = (rawPreview ?? '').trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        stdout?: unknown;
        stderr?: unknown;
        artifacts?: unknown;
      };
      if (parsed && typeof parsed === 'object' && ('stdout' in parsed || 'artifacts' in parsed)) {
        const parts: string[] = [];
        if (typeof parsed.stdout === 'string' && parsed.stdout.trim()) {
          parts.push(
            `stdout=${compactHeadTail(parsed.stdout.trim(), 900, 250, 600)}`,
          );
        }
        if (Array.isArray(parsed.artifacts) && parsed.artifacts.length > 0) {
          const artifactsJson = JSON.stringify(parsed.artifacts);
          parts.push(`artifacts=${artifactsJson.slice(0, PRIOR_ARTIFACTS_MAX_CHARS)}`);
        }
        if (typeof parsed.stderr === 'string' && parsed.stderr.trim()) {
          parts.push(`stderr=${compactHeadTail(parsed.stderr.trim(), 250, 100, 120)}`);
        }
        if (parts.length > 0) return parts.join(' | ');
      }
    } catch {
      // Không phải JSON hoàn chỉnh — dùng Head+Tail thường
    }
  }

  return compactHeadTail(
    trimmed,
    PRIOR_STEP_PREVIEW_MAX_CHARS,
    PRIOR_STEP_HEAD_CHARS,
    PRIOR_STEP_TAIL_CHARS,
  );
}

// Prompt của lượt chạy lại sau khi người dùng chọn ứng viên ở bước làm rõ.
export function buildClarifiedPrompt(
  originalPrompt: string,
  candidateLabel: string,
  candidateId: string | null | undefined,
): string {
  return `${originalPrompt}\n\n[Khách hàng được chọn: ${candidateLabel} (Mã: ${candidateId})]`;
}

function buildPriorCompletedStepsSection(
  priorToolCalls?: readonly ToolCallTraceDto[],
): string[] {
  const completedPriorLines = (priorToolCalls ?? [])
    .filter((tc) => tc.status === EStepExecutionStatus.SUCCESS)
    .map((tc) => {
      const preview = formatPriorStepPreview(tc.resultPreview);
      return `  • ${tc.tool} (ĐÃ XONG)${preview ? `: ${preview}` : ''}`;
    });

  if (completedPriorLines.length === 0) return [];
  return [
    '',
    '[CÁC BƯỚC ĐÃ HOÀN TẤT TRƯỚC KHI TẠM DỪNG]:',
    ...completedPriorLines,
    '  (Không cần chạy lại các bước đã hoàn tất trên; nếu bước còn lại vẫn thiếu công cụ/tích hợp thì báo rõ cho người dùng.)',
  ];
}

// Prompt của lượt chạy tiếp sau khi một hành động rủi ro đã được duyệt và thực thi thành công:
// báo tiến độ, cấm gọi lại hành động đó và dặn làm nốt các bước còn lại.
export function buildApprovalFollowUpPrompt(input: {
  originalPrompt: string;
  provider: string;
  toolName: string;
  resultText: string;
  priorToolCalls?: readonly ToolCallTraceDto[];
  artifactTurnId?: string;
  remainingArtifacts?: readonly string[];
}): string {
  const {
    originalPrompt,
    provider,
    toolName,
    resultText,
    priorToolCalls,
    artifactTurnId,
    remainingArtifacts = [],
  } = input;
  const priorSection = buildPriorCompletedStepsSection(priorToolCalls);
  const artifactsSection = buildRemainingArtifactsSection(
    artifactTurnId,
    remainingArtifacts,
  );

  return [
    '[BỐI CẢNH TIẾN ĐỘ THỰC THI]:',
    `- Yêu cầu gốc: "${originalPrompt}"`,
    `- Hành động rủi ro "${provider}.${toolName}" ĐÃ ĐƯỢC NGƯỜI DÙNG PHÊ DUYỆT VÀ ĐÃ THỰC THI THÀNH CÔNG trên hệ thống.`,
    `- Kết quả thực thi thực tế: ${resultText.slice(0, FOLLOW_UP_RESULT_MAX_CHARS)}`,
    ...priorSection,
    ...artifactsSection,
    '',
    '[CHỈ DẪN TIẾP TỤC]:',
    `1. TUYỆT ĐỐI KHÔNG gọi lại hành động "${toolName}" hoặc các bước đã hoàn tất trước đó (dữ liệu đã được ghi nhận trên hệ thống).`,
    '2. Nếu trong yêu cầu ban đầu CÒN BƯỚC TIẾP THEO (ví dụ: gửi thông báo Slack/Email, tổng hợp thêm...), hãy tiếp tục sử dụng công cụ phù hợp để hoàn tất.',
    '3. Nếu TẤT CẢ CÁC BƯỚC ĐÃ XONG, hãy viết câu trả lời hoàn chỉnh để báo cáo kết quả cho người dùng.',
  ].join('\n');
}

function buildRemainingArtifactsSection(
  artifactTurnId: string | undefined,
  remainingArtifacts: readonly string[],
): string[] {
  if (!artifactTurnId || remainingArtifacts.length === 0) {
    return [];
  }
  return [
    '',
    HITL_ARTIFACTS_HEADER,
    `- turnId: ${artifactTurnId}`,
    ...remainingArtifacts.map(
      (file) => `  • /tmp/artifacts/${artifactTurnId}/${file}`,
    ),
    `- ${HITL_ARTIFACTS_INSTRUCTION}`,
  ];
}

// Prompt của lượt chạy tiếp sau khi người dùng hoàn tất liên kết OAuth cho provider bị thiếu quyền.
export function buildAuthResumedPrompt(input: {
  originalPrompt: string;
  provider: string;
  toolName?: string;
  priorToolCalls?: readonly ToolCallTraceDto[];
}): string {
  const { originalPrompt, provider, toolName, priorToolCalls } = input;
  const priorSection = buildPriorCompletedStepsSection(priorToolCalls);
  const targetDesc = toolName ? `${provider}.${toolName}` : provider;

  return [
    '[BỐI CẢNH KHÔI PHỤC SAU XÁC THỰC]:',
    `- Yêu cầu gốc: "${originalPrompt}"`,
    `- Người dùng VỪA LIÊN KẾT XONG tài khoản OAuth cho tích hợp "${provider}" (trước đó bị gián đoạn tại "${targetDesc}").`,
    ...priorSection,
    '',
    '[CHỈ DẪN TIẾP TỤC]:',
    '1. Không chạy lại các bước đọc/tính toán đã hoàn tất thành công ở trên nếu kết quả vẫn còn hiệu lực.',
    `2. Thực hiện tiếp thao tác với "${provider}" và hoàn tất các bước còn lại trong yêu cầu gốc (nếu là thao tác ghi rủi ro cao, hệ thống vẫn sẽ kiểm tra duyệt như bình thường).`,
  ].join('\n');
}

// Prompt của lượt chạy tiếp sau khi user bổ sung tham số cho tool và tool đã chạy thành công.
export function buildElicitationFollowUpPrompt(input: {
  originalPrompt: string;
  provider: string;
  toolName: string;
  resultText: string;
  priorToolCalls?: readonly ToolCallTraceDto[];
}): string {
  const { originalPrompt, provider, toolName, resultText, priorToolCalls } = input;
  const priorSection = buildPriorCompletedStepsSection(priorToolCalls);

  return [
    ELICITATION_FOLLOWUP_HEADER,
    `- Yêu cầu gốc: "${originalPrompt}"`,
    `- Công cụ "${provider}.${toolName}" đã nhận đủ tham số bổ sung từ người dùng và ĐÃ THỰC THI XONG.`,
    `- Kết quả thực thi thực tế: ${resultText.slice(0, FOLLOW_UP_RESULT_MAX_CHARS)}`,
    ...priorSection,
    '',
    ...ELICITATION_FOLLOWUP_INSTRUCTIONS,
  ].join('\n');
}

// Mô tả ngắn mục tiêu tạm dừng elicitation phục vụ log điều phối.
export function formatElicitationPauseTarget(req: PendingElicitationRequest): string {
  if (req.provider && req.toolName) {
    return `${req.provider}.${req.toolName}`;
  }
  return req.spec.source;
}

// Prompt khôi phục lượt chạy sau khi user điền Form cho trường hợp LLM tự hỏi (`source = 'llm_prompt'`).
export function buildLlmElicitationResumePrompt(input: {
  originalPrompt: string;
  elicitationSpec?: ElicitationSpec | null;
  toolCalls?: readonly ToolCallTraceDto[];
}): string {
  const submitted = input.elicitationSpec?.submittedValues ?? {};
  const fieldLines: string[] = [];
  for (const field of input.elicitationSpec?.fields ?? []) {
    if (!(field.name in submitted)) continue;
    fieldLines.push(`- ${field.label} (${field.name}): ${String(submitted[field.name])}`);
  }
  const priorSection = buildPriorCompletedStepsSection(input.toolCalls);

  return [
    input.originalPrompt,
    '',
    LLM_ELICITATION_RESUME_HEADER,
    ...fieldLines,
    ...priorSection,
    '',
    ...LLM_ELICITATION_RESUME_INSTRUCTIONS,
  ].join('\n');
}

// Câu trả lời khi 100% worker của Fan-out thất bại (không gọi Aggregator).
export function buildFanoutAllFailedAnswer(
  workerResults: readonly { workerName: string; error?: string }[],
): string {
  const failureSummary = workerResults
    .map((r) => `- ${r.workerName}: ${r.error ?? 'Lỗi không xác định'}`)
    .join('\n');
  return `⚠️ Không thể tổng hợp dữ liệu (không thể cung cấp kết quả) do toàn bộ nguồn worker đều gặp sự cố:\n${failureSummary}`;
}

// Kết quả của Aggregator khi không có worker nào thành công.
export function buildAggregatorNoSuccessMessage(totalWorkers: number): string {
  return `Tất cả ${totalWorkers} nguồn dữ liệu đều gặp lỗi và không thể cung cấp kết quả. Vui lòng thử lại sau.`;
}

// Prompt cô lập của sub-agent: dữ liệu do agent chính cung cấp (nếu có) rồi nhiệm vụ.
export function buildIsolatedSubAgentPrompt(
  context: string | undefined,
  task: string,
): string {
  return context
    ? `=== DỮ LIỆU CUNG CẤP TỪ AGENT CHÍNH ===\n${context}\n\n=== NHIỆM VỤ CẦN THỰC HIỆN ===\n${task}`
    : task;
}

export function buildSubAgentFailureResult(errorMessage: string | undefined): string {
  return `Sub-agent không thể hoàn thành nhiệm vụ do lỗi: ${errorMessage}`;
}

// Thông báo khi tool đã được người dùng duyệt nhưng thực thi thất bại lúc resume.
export function buildApprovedToolFailureMessage(
  toolName: string,
  resultText: string,
): string {
  return `⚠️ Hành động "${toolName}" đã được duyệt nhưng thực thi thất bại:\n${resultText}`;
}
