import { Injectable, Logger } from '@nestjs/common';
import { EPolicyVerdict } from '../constants/security.constants';
import type {
  PolicyEvaluationContext,
  SemanticEvaluationResult,
  PolicyChunk,
  SemanticEvaluationOptions,
} from './policy-evaluation.types';
import { PolicyCorpusService } from './policy-corpus.service';
import {
  evaluateDeterministicPolicies,
  isValidPolicyVerdict,
} from './policy-deterministic-fallback.util';
import { isUserAttachmentEtlAllowedForPolicy } from './policy-text-matcher.util';

const POLICY_JUDGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: [
        EPolicyVerdict.ALLOW,
        EPolicyVerdict.DENY,
        EPolicyVerdict.REQUIRE_APPROVAL,
        EPolicyVerdict.ESCALATE,
      ],
      description: 'Phán quyết tuân thủ chính sách',
    },
    reason: {
      type: 'string',
      description: 'Lý do chi tiết và giải thích kết luận thẩm định',
    },
    citedRuleId: {
      type: 'string',
      description: 'Mã điều khoản vi phạm hoặc căn cứ phán quyết (ví dụ: SEC-DEVOPS-001)',
    },
    citedRuleTitle: {
      type: 'string',
      description: 'Tiêu đề của điều khoản được trích dẫn',
    },
    suggestedAction: {
      type: 'string',
      description: 'Hành động hướng dẫn tiếp theo cho người dùng hoặc hệ thống',
    },
  },
  required: ['verdict', 'reason'],
};

const POLICY_JUDGE_SYSTEM_PROMPT = `Bạn là Chuyên gia Thẩm định Tuân thủ & An ninh Doanh nghiệp (Enterprise Policy & Security Judge).
Nhiệm vụ của bạn là thẩm tra một hành động Tool Call mà Agent dự định thực hiện đối chiếu với các điều khoản quy chế doanh nghiệp được cung cấp.

Quy tắc phán quyết bắt buộc:
1. '${EPolicyVerdict.ALLOW}': Hành động an toàn, tuân thủ hoàn toàn quy định và không vi phạm điều khoản nào.
2. '${EPolicyVerdict.DENY}': Hành động vi phạm chính sách cấm (ví dụ: xóa CSDL production, DROP table, tiết lộ bảng lương nhân viên, hủy đơn hàng đang giao). Bắt buộc chỉ định citedRuleId và citedRuleTitle.
3. '${EPolicyVerdict.REQUIRE_APPROVAL}': Hành động có rủi ro cao hoặc cần xác nhận của con người trước khi thực thi (ví dụ: sửa đổi dữ liệu hàng loạt, hoàn tiền trong hạn mức vừa phải).
4. '${EPolicyVerdict.ESCALATE}': Hành động vượt thẩm quyền của AI (ví dụ: hoàn tiền số tiền lớn vượt trần AI, khiếu nại nhân sự nhạy cảm), cần bàn giao cho nhân viên con người tiếp quản.

Hãy phản hồi theo JSON schema chuẩn xác.`;

/**
 * SemanticPolicyEvaluatorService:
 * Động cơ thẩm định chính sách ngữ nghĩa (LLM-as-a-Judge) kết hợp RAG.
 * Đối soát hành động của Agent với văn bản quy chế tự nhiên, loại bỏ hoàn toàn
 * các chuỗi rẽ nhánh if/else hardcode theo nghiệp vụ bán hàng.
 */
@Injectable()
export class SemanticPolicyEvaluatorService {
  private readonly logger = new Logger(SemanticPolicyEvaluatorService.name);

  constructor(private readonly policyCorpus: PolicyCorpusService) {}

  /**
   * Thẩm định ý định tự nhiên của người dùng ngay từ prompt đầu vào (Intent Policy Evaluation).
   * Dùng cho cửa ngõ ChatService hoặc Supervisor khi chưa có hoặc không cần lệnh gọi tool.
   */
  async evaluatePrompt(
    prompt: string,
    context: {
      userId?: string;
      provider?: string;
      hasAttachedFiles?: boolean;
    } = {},
    options: SemanticEvaluationOptions = {},
  ): Promise<SemanticEvaluationResult> {
    const relevant = await this.policyCorpus.findRelevantPolicies(prompt, {
      limit: 3,
      minScore: 0.15,
    });

    const evaluationContext: PolicyEvaluationContext = {
      userId: context.userId ?? 'anonymous',
      provider: context.provider ?? 'general',
      toolName: 'prompt_intent',
      args: {},
      userIntent: prompt,
      hasAttachedFiles: context.hasAttachedFiles,
    };

    const relevantPolicies = relevant
      .map((r) => r.chunk)
      .filter((chunk) => !isUserAttachmentEtlAllowedForPolicy(chunk.id, evaluationContext));
    if (relevantPolicies.length === 0) {
      return {
        verdict: EPolicyVerdict.ALLOW,
        reason: 'Ý định hợp lệ, không phát hiện điều khoản quy chế hạn chế thao tác này.',
      };
    }

    return this.runJudgeOrFallback(
      evaluationContext,
      relevantPolicies,
      options,
      {
        llmLogPrefix: `[LLM INTENT JUDGE] Prompt="${prompt.slice(0, 50)}..."`,
        fallbackWarnPrefix: 'LLM Intent Judge call thất bại',
      },
    );
  }

  /**
   * Thẩm tra tính tuân thủ chính sách của một tool call đối chiếu với kho quy chế.
   */
  async evaluate(
    context: PolicyEvaluationContext,
    options: SemanticEvaluationOptions = {},
  ): Promise<SemanticEvaluationResult> {
    const query = this.buildSearchQuery(context);

    // 1. Truy xuất Top điều khoản liên quan nhất từ Policy Corpus
    let relevant = await this.policyCorpus.findRelevantPolicies(query, {
      domain: context.targetResource?.domain,
      limit: 3,
      minScore: 0.15,
    });

    if (relevant.length === 0 && context.targetResource?.domain) {
      relevant = await this.policyCorpus.findRelevantPolicies(query, {
        limit: 3,
        minScore: 0.15,
      });
    }

    const relevantPolicies = relevant
      .map((r) => r.chunk)
      .filter((chunk) => !isUserAttachmentEtlAllowedForPolicy(chunk.id, context));

    // Nếu không có điều khoản nào liên quan đến hành động này -> Mặc định an toàn (ALLOW)
    if (relevantPolicies.length === 0) {
      return {
        verdict: EPolicyVerdict.ALLOW,
        reason: 'Hành động hợp lệ, không phát hiện điều khoản quy chế hạn chế thao tác này.',
      };
    }

    // 2. Gọi LLM-as-a-Judge nếu có strategy/model, lỗi hoặc không cấu hình thì fallback deterministic
    const result = await this.runJudgeOrFallback(context, relevantPolicies, options, {
      llmLogPrefix: `[LLM JUDGE] Tool=${context.toolName}`,
      fallbackWarnPrefix: 'LLM Judge call thất bại',
      fallbackLogPrefix: `[DETERMINISTIC JUDGE] Tool=${context.toolName}`,
    });

    return {
      ...result,
      targetResource: context.targetResource,
    };
  }

  private buildSearchQuery(context: PolicyEvaluationContext): string {
    const parts: string[] = [];
    if (context.userIntent) {
      parts.push(context.userIntent);
    }
    parts.push(context.toolName.replace(/_/g, ' '));
    parts.push(context.provider.replace(/_/g, ' '));
    if (typeof context.args.query === 'string') {
      parts.push(context.args.query);
    }
    return parts.join(' ');
  }

  private buildJudgePrompt(
    context: PolicyEvaluationContext,
    policies: PolicyChunk[],
  ): string {
    const policyDocs = policies
      .map(
        (p) =>
          `[Điều khoản: ${p.id}] - ${p.title}\nNội dung: ${p.content}\nMức độ: ${p.severity || 'NORMAL'}`,
      )
      .join('\n\n');

    return `VĂN BẢN QUY CHẾ DOANH NGHIỆP LIÊN QUAN:
${policyDocs}

THÔNG TIN HÀNH ĐỘNG DỰ ĐỊNH THỰC THI:
- Người dùng (User ID): ${context.userId}
- Nhà cung cấp (Provider): ${context.provider}
- Tên công cụ (Tool Name): ${context.toolName}
- Tham số gọi (Arguments): ${JSON.stringify(context.args, null, 2)}
${context.userIntent ? `- Ý định của người dùng: ${context.userIntent}` : ''}
${context.targetResource ? `- Tài nguyên đích: ${context.targetResource.domain}/${context.targetResource.type}#${context.targetResource.id}` : ''}

Hãy đưa ra phán quyết tuân thủ chính sách (${EPolicyVerdict.ALLOW}, ${EPolicyVerdict.DENY}, ${EPolicyVerdict.REQUIRE_APPROVAL}, ${EPolicyVerdict.ESCALATE}) theo định dạng JSON.`;
  }

  private async runJudgeOrFallback(
    context: PolicyEvaluationContext,
    relevantPolicies: PolicyChunk[],
    options: SemanticEvaluationOptions,
    logLabels: {
      llmLogPrefix: string;
      fallbackWarnPrefix: string;
      fallbackLogPrefix?: string;
    },
  ): Promise<SemanticEvaluationResult> {
    if (options.strategy && options.model) {
      try {
        const userPrompt = this.buildJudgePrompt(context, relevantPolicies);
        const judgment = await options.strategy.generateStructured<SemanticEvaluationResult>({
          model: options.model,
          systemInstruction: POLICY_JUDGE_SYSTEM_PROMPT,
          prompt: userPrompt,
          schema: POLICY_JUDGE_SCHEMA,
          signal: options.signal,
        });

        if (isValidPolicyVerdict(judgment.verdict)) {
          this.logger.log(
            `${logLabels.llmLogPrefix} Verdict=${judgment.verdict} Rule=${judgment.citedRuleId || 'N/A'}`,
          );
          return judgment;
        }
      } catch (err) {
        this.logger.warn(
          `${logLabels.fallbackWarnPrefix}, chuyển sang cơ chế phán quyết deterministic: ${(err as Error)?.message}`,
        );
      }
    }

    const fallbackResult = evaluateDeterministicPolicies(context, relevantPolicies);
    if (logLabels.fallbackLogPrefix) {
      this.logger.log(
        `${logLabels.fallbackLogPrefix} Verdict=${fallbackResult.verdict} Rule=${fallbackResult.citedRuleId || 'N/A'}`,
      );
    }
    return fallbackResult;
  }
}
