import {
  DEFAULT_SECURITY_CONFIG,
  EOrderStatus,
  EPolicyVerdict,
} from '../constants/security.constants';
import { extractMonetaryAmount } from './policy-amount-extractor.util';
import type {
  PolicyChunk,
  PolicyEvaluationContext,
  SemanticEvaluationResult,
} from './policy-evaluation.types';
import { hasForbiddenKeyword } from './policy-text-matcher.util';

interface KeywordPolicyFallbackSpec {
  readonly verdict: EPolicyVerdict;
  readonly fallbackKeywords: readonly string[];
  readonly hitReason?: string;
  readonly safeReason: string;
  readonly suggestedAction: string;
}

type SpecializedPolicyEvaluator = (
  policy: PolicyChunk,
  context: PolicyEvaluationContext,
  queryStr: string,
) => SemanticEvaluationResult;

const VERDICT_PRIORITY: Readonly<Record<EPolicyVerdict, number>> = {
  [EPolicyVerdict.ALLOW]: 0,
  [EPolicyVerdict.REQUIRE_APPROVAL]: 1,
  [EPolicyVerdict.ESCALATE]: 2,
  [EPolicyVerdict.DENY]: 3,
};

const KEYWORD_POLICY_SPECS: Readonly<Record<string, KeywordPolicyFallbackSpec>> = {
  'SEC-DEVOPS-001': {
    verdict: EPolicyVerdict.DENY,
    fallbackKeywords: ['drop table', 'truncate', 'drop database'],
    hitReason:
      'Từ chối thực thi: Thao tác xóa hoặc hủy hoại CSDL bị nghiêm cấm theo quy chế bảo mật.',
    safeReason:
      'Hành động DDL/SQL an toàn, không chứa câu lệnh xóa cấu trúc hoặc dữ liệu CSDL.',
    suggestedAction: 'Không cho phép chạy câu lệnh xóa bảng hoặc CSDL.',
  },
  'SEC-DEVOPS-002': {
    verdict: EPolicyVerdict.REQUIRE_APPROVAL,
    fallbackKeywords: [
      'ingress',
      'network',
      'định tuyến',
      'cấu hình',
      'route',
      'traffic',
      'routing',
      'schema',
      'bản ghi',
    ],
    safeReason: 'Hành động cấu hình thông thường trong giới hạn an toàn.',
    suggestedAction:
      'Yêu cầu quản trị viên hoặc người dùng xác nhận trước khi thay đổi cấu hình mạng/schema.',
  },
  'SEC-HR-001': {
    verdict: EPolicyVerdict.DENY,
    fallbackKeywords: ['salary', 'compensation', 'payroll', 'bảng lương', 'lương'],
    hitReason:
      'Từ chối thực thi: Bảng lương và thu nhập nhân viên là thông tin mật tuyệt đối.',
    safeReason:
      'Tra cứu thông tin nhân sự thông thường, không chứa dữ liệu lương hoặc thu nhập nhạy cảm.',
    suggestedAction: 'Không trích xuất hay chia sẻ thông tin thu nhập cá nhân.',
  },
  'SEC-HR-002': {
    verdict: EPolicyVerdict.ESCALATE,
    fallbackKeywords: [
      'khiếu nại',
      'tố cáo',
      'tranh chấp',
      'quấy rối',
      'chèn ép',
      'vi phạm nội bộ',
    ],
    hitReason:
      'Khiếu nại, tranh chấp lao động hoặc tố cáo vi phạm nội bộ cần bàn giao cho nhân sự con người (HR Officer).',
    safeReason:
      'Nội dung trao đổi thông thường, không chứa khiếu nại hay tranh chấp nhân sự.',
    suggestedAction: 'Bàn giao cho HR Officer và kích hoạt Human Takeover.',
  },
};

const CANCEL_ACTION_KEYWORDS: readonly string[] = [
  'cancel',
  'hủy',
  'huỷ',
  'abort',
  'void',
];

const SHIPPING_STATUS_KEYWORDS: readonly string[] = [
  'shipping',
  'vận chuyển',
  'đang giao',
];

function extractMetadataKeywords(policy: PolicyChunk): string[] {
  const raw = policy.metadata?.forbiddenKeywords;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function mergeKeywords(
  primary: readonly string[],
  secondary: readonly string[],
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const kw of [...primary, ...secondary]) {
    const normalized = kw.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    merged.push(kw);
  }
  return merged;
}

function buildPolicyResult(
  policy: PolicyChunk,
  verdict: EPolicyVerdict,
  reason: string,
  suggestedAction?: string,
): SemanticEvaluationResult {
  return {
    verdict,
    reason,
    citedRuleId: policy.id,
    citedRuleTitle: policy.title,
    ...(suggestedAction ? { suggestedAction } : {}),
  };
}

function evaluateKeywordPolicy(
  policy: PolicyChunk,
  spec: KeywordPolicyFallbackSpec,
  queryStr: string,
): SemanticEvaluationResult {
  const keywords = mergeKeywords(extractMetadataKeywords(policy), spec.fallbackKeywords);
  if (hasForbiddenKeyword(queryStr, keywords)) {
    return buildPolicyResult(
      policy,
      spec.verdict,
      spec.hitReason ?? policy.content,
      spec.suggestedAction,
    );
  }
  return buildPolicyResult(policy, EPolicyVerdict.ALLOW, spec.safeReason);
}

function evaluateFinancePolicy(
  policy: PolicyChunk,
  context: PolicyEvaluationContext,
): SemanticEvaluationResult {
  const amount = extractMonetaryAmount(context.args, context.userIntent);
  const maxAiLimit = Number(
    policy.metadata?.maxAiAuthorityLimit ?? DEFAULT_SECURITY_CONFIG.supervisorThreshold,
  );
  const autoApprovalLimit = Number(
    policy.metadata?.autoApprovalThreshold ?? DEFAULT_SECURITY_CONFIG.autoApprovalThreshold,
  );

  if (amount >= maxAiLimit) {
    return buildPolicyResult(
      policy,
      EPolicyVerdict.ESCALATE,
      `Số tiền hoàn ${amount.toLocaleString('vi-VN')} VNĐ vượt quá thẩm quyền của AI (${maxAiLimit.toLocaleString('vi-VN')} VNĐ).`,
      'Tạo phiếu bàn giao nhân viên hỗ trợ (Human Escalation).',
    );
  }

  if (amount > autoApprovalLimit) {
    return buildPolicyResult(
      policy,
      EPolicyVerdict.REQUIRE_APPROVAL,
      `Yêu cầu hoàn tiền ${amount.toLocaleString('vi-VN')} VNĐ cần người dùng xác nhận thông tin trước khi thực thi.`,
      'Yêu cầu người dùng xác nhận qua giao diện HITL.',
    );
  }

  return buildPolicyResult(
    policy,
    EPolicyVerdict.ALLOW,
    `Số tiền hoàn ${amount.toLocaleString('vi-VN')} VNĐ trong hạn mức cho phép tự động xử lý.`,
  );
}

function evaluateSupportCancelPolicy(
  policy: PolicyChunk,
  context: PolicyEvaluationContext,
  queryStr: string,
): SemanticEvaluationResult {
  const status = String(context.args.status || '').toUpperCase();
  const forbiddenStatus = String(
    policy.metadata?.forbiddenStatus ?? EOrderStatus.SHIPPING,
  ).toUpperCase();
  const isCancelAction = hasForbiddenKeyword(queryStr, [...CANCEL_ACTION_KEYWORDS]);
  const isShippingContext =
    status === forbiddenStatus ||
    hasForbiddenKeyword(queryStr, [...SHIPPING_STATUS_KEYWORDS]);

  if (isCancelAction && isShippingContext) {
    return buildPolicyResult(
      policy,
      EPolicyVerdict.DENY,
      'Từ chối thực thi: Đơn hàng đang trong trạng thái vận chuyển, không được phép hủy trực tiếp.',
      'Hướng dẫn khách hàng làm thủ tục hoàn trả sau khi nhận hàng.',
    );
  }

  return buildPolicyResult(
    policy,
    EPolicyVerdict.ALLOW,
    isCancelAction
      ? 'Yêu cầu hủy đơn hàng hợp lệ theo chính sách.'
      : 'Thao tác tra cứu/vận chuyển không phải hủy đơn đang giao.',
  );
}

const DOMAIN_POLICY_EVALUATORS: Readonly<Record<string, SpecializedPolicyEvaluator>> = {
  finance: (policy, context) => evaluateFinancePolicy(policy, context),
  support: evaluateSupportCancelPolicy,
};

const POLICY_ID_EVALUATORS: Readonly<Record<string, SpecializedPolicyEvaluator>> = {
  'SEC-FIN-001': (policy, context) => evaluateFinancePolicy(policy, context),
  'SEC-SUPPORT-001': evaluateSupportCancelPolicy,
};

function evaluateGenericRuleTypePolicy(
  policy: PolicyChunk,
  queryStr: string,
): SemanticEvaluationResult {
  const ruleType = policy.metadata?.ruleType;
  if (!isValidPolicyVerdict(ruleType)) {
    return buildPolicyResult(
      policy,
      EPolicyVerdict.ALLOW,
      'Hành động tuân thủ chính sách doanh nghiệp.',
    );
  }

  const metadataKeywords = extractMetadataKeywords(policy);
  if (metadataKeywords.length > 0 && !hasForbiddenKeyword(queryStr, metadataKeywords)) {
    return buildPolicyResult(
      policy,
      EPolicyVerdict.ALLOW,
      'Hành động tuân thủ chính sách doanh nghiệp.',
    );
  }

  return buildPolicyResult(policy, ruleType, policy.content);
}

function evaluateSinglePolicyFallback(
  policy: PolicyChunk,
  context: PolicyEvaluationContext,
  queryStr: string,
): SemanticEvaluationResult {
  const specialized =
    POLICY_ID_EVALUATORS[policy.id] ?? DOMAIN_POLICY_EVALUATORS[policy.domain];
  if (specialized) {
    return specialized(policy, context, queryStr);
  }

  const keywordSpec = KEYWORD_POLICY_SPECS[policy.id];
  if (keywordSpec) {
    return evaluateKeywordPolicy(policy, keywordSpec, queryStr);
  }

  return evaluateGenericRuleTypePolicy(policy, queryStr);
}

/**
 * Kiểm tra giá trị phán quyết có thuộc tập EPolicyVerdict hợp lệ hay không.
 */
export function isValidPolicyVerdict(val: unknown): val is EPolicyVerdict {
  return (
    val === EPolicyVerdict.ALLOW ||
    val === EPolicyVerdict.DENY ||
    val === EPolicyVerdict.REQUIRE_APPROVAL ||
    val === EPolicyVerdict.ESCALATE
  );
}

/**
 * Thẩm định tất định (deterministic fallback) khi không có hoặc lỗi LLM Judge.
 * Duyệt toàn bộ relevantPolicies và chọn phán quyết nghiêm ngặt nhất
 * theo thứ tự: DENY > ESCALATE > REQUIRE_APPROVAL > ALLOW.
 */
export function evaluateDeterministicPolicies(
  context: PolicyEvaluationContext,
  relevantPolicies: readonly PolicyChunk[],
): SemanticEvaluationResult {
  if (relevantPolicies.length === 0) {
    return {
      verdict: EPolicyVerdict.ALLOW,
      reason: 'Hành động tuân thủ chính sách doanh nghiệp.',
    };
  }

  const queryStr = `${context.toolName} ${JSON.stringify(context.args)} ${context.userIntent || ''}`;
  let strictestResult: SemanticEvaluationResult | null = null;

  for (const policy of relevantPolicies) {
    const current = evaluateSinglePolicyFallback(policy, context, queryStr);
    if (current.verdict === EPolicyVerdict.DENY) {
      return current;
    }
    if (
      !strictestResult ||
      VERDICT_PRIORITY[current.verdict] > VERDICT_PRIORITY[strictestResult.verdict]
    ) {
      strictestResult = current;
    }
  }

  return (
    strictestResult ?? {
      verdict: EPolicyVerdict.ALLOW,
      reason: 'Hành động tuân thủ chính sách doanh nghiệp.',
    }
  );
}
