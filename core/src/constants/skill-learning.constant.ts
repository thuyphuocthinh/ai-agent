import {
  EHitlCorrectionAction,
  ESkillProposalDecision,
  ESkillProposalStatus,
} from './orchestration.enum';

export const SKILL_LEARNING_CONSTANTS = {
  MIN_REPEATED_CORRECTIONS: 3,
  LOOKBACK_DAYS: 30,
  MS_PER_DAY: 86_400_000,
  MAX_RULE_CHARS: 300,
  MAX_RULE_DIFF_FIELDS: 3,
  MAX_LEARNED_RULES_PER_SKILL: 10,
  PROPOSALS_LIST_LIMIT: 50,
  UNNOTIFIED_PROPOSALS_BATCH_LIMIT: 20,
  MAX_ALLOWED_PROVIDERS_PER_RUN: 20,
  MAX_RETAINED_HEADLESS_RUNS: 200,
  FORBIDDEN_ARG_KEYS: ['id', 'name'] as readonly string[],
  SKILL_PROPOSAL_STATUSES: Object.values(
    ESkillProposalStatus,
  ) as readonly ESkillProposalStatus[],
  LEARNED_RULES_SECTION_HEADING: '## Quy tắc bổ sung từ HITL',
  TELEGRAM_CALLBACK_PREFIX: 'skp',
  DAILY_ETL_SKILL_SLUG: 'template-preserving-etl',
  ACTION_RULE_LABELS: {
    [EHitlCorrectionAction.EDIT_AND_APPROVE]: 'ưu tiên sửa tham số',
    [EHitlCorrectionAction.ELICIT]: 'điền mặc định/ưu tiên',
  },
  DECISION_TO_STATUS: {
    [ESkillProposalDecision.APPROVE]: ESkillProposalStatus.APPROVED,
    [ESkillProposalDecision.REJECT]: ESkillProposalStatus.REJECTED,
  },
  ENV_KEYS: {
    DAILY_ETL_CRON_ENABLED: 'DAILY_ETL_CRON_ENABLED',
    SKILL_LEARNING_CRON_ENABLED: 'SKILL_LEARNING_CRON_ENABLED',
    TELEGRAM_BOT_TOKEN: 'TELEGRAM_BOT_TOKEN',
    TELEGRAM_ALLOWED_CHAT_IDS: 'TELEGRAM_ALLOWED_CHAT_IDS',
  },
  DEFAULT_TIMEZONE: 'Asia/Ho_Chi_Minh',
  DEFAULT_LEARN_CRON: '0 20 * * *',
  DEFAULT_DAILY_ETL_CRON: '0 18 * * *',
  DEFAULT_DAILY_ETL_PROMPT:
    'Sử dụng skill template-preserving-etl: kiểm tra các báo cáo mới trên Google Drive và email đính kèm Gmail hôm nay, đối soát chuẩn hóa và chuẩn bị nạp vào Google Sheet tổng hợp (tạo thẻ duyệt WRITE GUARD trước khi ghi).',
  DEFAULT_DAILY_ETL_ALLOWED_PROVIDERS: [
    'compute',
    'google_drive',
    'google_mail',
    'google_sheets',
  ] as readonly string[],
} as const;
