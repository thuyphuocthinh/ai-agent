import type { ConfigService } from '@nestjs/config';
import {
  ESkillProposalStatus,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import type {
  ISkillProposalReviewer,
  SkillLearningProposalRecord,
} from '../../../contracts';
import type { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import { SkillLearningCronService } from './skill-learning.cron';

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function makeProposal(id: string): SkillLearningProposalRecord {
  return {
    id,
    tenantId: 'default',
    skillSlug: 'template-preserving-etl',
    provider: 'google_sheets',
    toolName: 'batch_update_values',
    fingerprint: `fp-${id}`,
    proposedRule: `Khi gọi google_sheets.batch_update_values, ưu tiên sheetName="Tab_${id}".`,
    sampleSummary: 'sheetName',
    evidenceCount: 3,
    status: ESkillProposalStatus.PENDING,
    notifiedAt: null,
    reviewedAt: null,
    createdAt: new Date('2026-12-13T00:00:00Z'),
    updatedAt: new Date('2026-12-13T00:00:00Z'),
  };
}

describe('SkillLearningCronService', () => {
  let reviewer: jest.Mocked<ISkillProposalReviewer>;
  let telegramApi: jest.Mocked<Pick<TelegramBotApiClient, 'sendMessage'>>;
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of Object.values(SKILL_LEARNING_CONSTANTS.ENV_KEYS)) {
      originalEnv[key] = process.env[key];
      delete process.env[key];
    }
    reviewer = {
      aggregatePendingProposals: jest.fn().mockResolvedValue([]),
      listProposals: jest.fn().mockResolvedValue([]),
      listUnnotifiedPendingProposals: jest.fn().mockResolvedValue([]),
      markProposalsNotified: jest.fn().mockResolvedValue(undefined),
      reviewProposal: jest.fn(),
    };
    telegramApi = {
      sendMessage: jest.fn().mockResolvedValue({ message_id: 101 }),
    };
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    jest.restoreAllMocks();
  });

  it('skips when SKILL_LEARNING_CRON_ENABLED is false', async () => {
    const cron = new SkillLearningCronService(
      reviewer,
      telegramApi as unknown as TelegramBotApiClient,
      makeConfig({ SKILL_LEARNING_CRON_ENABLED: 'false' }),
    );

    await cron.runNightlySkillProposalReview();
    expect(reviewer.aggregatePendingProposals).not.toHaveBeenCalled();
  });

  it('does not send Telegram messages when there are 0 unnotified proposals', async () => {
    const cron = new SkillLearningCronService(
      reviewer,
      telegramApi as unknown as TelegramBotApiClient,
      makeConfig({
        SKILL_LEARNING_CRON_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: 'bot-tok',
        TELEGRAM_ALLOWED_CHAT_IDS: '999',
      }),
    );

    await cron.runNightlySkillProposalReview();

    expect(reviewer.aggregatePendingProposals).toHaveBeenCalledTimes(1);
    expect(telegramApi.sendMessage).not.toHaveBeenCalled();
    expect(reviewer.markProposalsNotified).not.toHaveBeenCalled();
  });

  it('marks only successfully sent proposal IDs when Telegram fails on a subsequent card', async () => {
    reviewer.listUnnotifiedPendingProposals.mockResolvedValueOnce([
      makeProposal('prop-1'),
      makeProposal('prop-2'),
    ]);
    telegramApi.sendMessage
      .mockResolvedValueOnce({ message_id: 201 })
      .mockRejectedValueOnce(new Error('Telegram 429'));

    const cron = new SkillLearningCronService(
      reviewer,
      telegramApi as unknown as TelegramBotApiClient,
      makeConfig({
        SKILL_LEARNING_CRON_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: 'bot-tok',
        TELEGRAM_ALLOWED_CHAT_IDS: '888',
      }),
    );

    await cron.runNightlySkillProposalReview();

    expect(telegramApi.sendMessage).toHaveBeenCalledTimes(2);
    expect(reviewer.markProposalsNotified).toHaveBeenCalledWith(['prop-1']);
  });
});
