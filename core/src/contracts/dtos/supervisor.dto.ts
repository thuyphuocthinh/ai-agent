import { ESupervisorVerdict } from '@agent/core/constants';
export class AvailableAgentDto {
  provider: string;
  label: string;
  description: string;
  /** false chỉ khi provider OAuth2 chưa kết nối nhưng được suy ra từ prompt để kích hoạt JIT Auth. */
  connected?: boolean;
}

// Vai trò chuyên môn hoá do Supervisor sinh cho 1 bước (Hybrid Persona). CHỈ là
// chỉ dẫn văn bản ghép vào system prompt của Worker — không bao giờ mở rộng
// hay thu hẹp tập tool mà Worker cố định được cấp.
export type PersonaOutputFormat = 'markdown_table' | 'key_value_json' | 'concise_summary';

export class PersonaDto {
  role: string;
  goal: string;
  constraints?: string[];
  tone?: string;
  outputFormat?: PersonaOutputFormat;
}

export class DelegationDto {
  agent: string;
  task: string;
  mustExecute?: boolean;
  persona?: PersonaDto;
  stage?: number;
  dependsOn?: number[];
}

export interface SupervisorElicitationFieldDraft {
  name: string;
  label: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'enum';
  required: boolean;
  description?: string | null;
  enumValues?: string[] | null;
}

export interface SupervisorElicitationDraft {
  message: string;
  fields: SupervisorElicitationFieldDraft[];
}

// Plan-and-Execute (xem accuracy.md) — thay cho SupervisorDecisionDto cũ.
// "steps" là TOÀN BỘ các bước CÒN LẠI, đúng thứ tự — không chỉ 1 round/lần.
export class SupervisorPlanDto {
  rationale?: string;
  action: 'respond' | 'plan' | 'elicit';
  answer?: string;
  rememberFact?: string;
  steps?: DelegationDto[];
  elicitation?: SupervisorElicitationDraft | null;
  ambiguousCandidates?: AvailableAgentDto[];
}

export type SupervisorEvaluateVerdict = ESupervisorVerdict;

// Trả về SAU MỖI bước trong kế hoạch — quyết định có bám theo kế hoạch cũ
// (continue), lập lại kế hoạch (re-plan), hay dừng vì đã đủ dữ liệu (done).
export class SupervisorEvaluateDto {
  verdict: SupervisorEvaluateVerdict;
  reason?: string;
}

/** 1 vòng delegate đã chạy xong trong turn hiện tại — đưa lại cho Supervisor
 * ở vòng quyết định tiếp theo để nó biết đã làm gì, kết quả ra sao. */
export class SupervisorRoundDto {
  agent: string;
  task: string;
  result: string;
}
