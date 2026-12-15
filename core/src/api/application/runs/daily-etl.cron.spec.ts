import type { ConfigService } from '@nestjs/config';
import { SKILL_LEARNING_CONSTANTS } from '@agent/core/constants';
import type { ISkillCatalogReader, ISkillPlaybookDetail } from '../../../contracts';
import { DailyEtlCronService } from './daily-etl.cron';
import type { RunsService } from './runs.service';

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

describe('DailyEtlCronService', () => {
  let runsService: jest.Mocked<Pick<RunsService, 'enqueue'>>;
  let skillCatalog: jest.Mocked<Pick<ISkillCatalogReader, 'getSkillBySlug'>>;
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of Object.values(SKILL_LEARNING_CONSTANTS.ENV_KEYS)) {
      originalEnv[key] = process.env[key];
      delete process.env[key];
    }
    runsService = {
      enqueue: jest.fn().mockResolvedValue({ runId: 'run-etl-1' }),
    };
    skillCatalog = {
      getSkillBySlug: jest.fn().mockResolvedValue(null),
    };
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    jest.restoreAllMocks();
  });

  it('skips when DAILY_ETL_CRON_ENABLED is false or missing', async () => {
    const cron = new DailyEtlCronService(
      runsService as unknown as RunsService,
      skillCatalog as unknown as ISkillCatalogReader,
      makeConfig({ TELEGRAM_ALLOWED_CHAT_IDS: '999' }),
    );
    await cron.runDailyEtlPipeline();
    expect(runsService.enqueue).not.toHaveBeenCalled();
  });

  it('skips when TELEGRAM_ALLOWED_CHAT_IDS is missing or invalid', async () => {
    const cron = new DailyEtlCronService(
      runsService as unknown as RunsService,
      skillCatalog as unknown as ISkillCatalogReader,
      makeConfig({ DAILY_ETL_CRON_ENABLED: 'true' }),
    );
    await cron.runDailyEtlPipeline();
    expect(runsService.enqueue).not.toHaveBeenCalled();
  });

  it('reads ETL prompt, allowedProviders, and files from DB skill metadata when configured', async () => {
    const skill: ISkillPlaybookDetail = {
      id: 'sk-etl',
      tenantId: 'default',
      slug: SKILL_LEARNING_CONSTANTS.DAILY_ETL_SKILL_SLUG,
      name: 'ETL',
      description: 'ETL',
      instructions: '# ETL',
      tools: ['batch_update_values'],
      tags: ['etl'],
      isActive: true,
      metadata: {
        dailyEtlPrompt: 'Tổng hợp báo cáo bán hàng cuối ngày',
        dailyEtlAllowedProviders: ['compute', 'google_sheets'],
        dailyEtlFiles: ['https://cdn.example.com/sales.xlsx'],
      },
    };
    skillCatalog.getSkillBySlug.mockResolvedValueOnce(skill);

    const cron = new DailyEtlCronService(
      runsService as unknown as RunsService,
      skillCatalog as unknown as ISkillCatalogReader,
      makeConfig({
        DAILY_ETL_CRON_ENABLED: 'true',
        TELEGRAM_ALLOWED_CHAT_IDS: '555666, 777888',
      }),
    );

    await cron.runDailyEtlPipeline();

    expect(skillCatalog.getSkillBySlug).toHaveBeenCalledWith(
      SKILL_LEARNING_CONSTANTS.DAILY_ETL_SKILL_SLUG,
    );
    expect(runsService.enqueue).toHaveBeenCalledWith({
      prompt: 'Tổng hợp báo cáo bán hàng cuối ngày',
      allowedProviders: ['compute', 'google_sheets'],
      files: ['https://cdn.example.com/sales.xlsx'],
      notifyTelegramChatId: 555666,
    });
  });

  it('falls back to SKILL_LEARNING_CONSTANTS defaults when DB skill has no custom ETL metadata', async () => {
    const cron = new DailyEtlCronService(
      runsService as unknown as RunsService,
      skillCatalog as unknown as ISkillCatalogReader,
      makeConfig({
        DAILY_ETL_CRON_ENABLED: 'true',
        TELEGRAM_ALLOWED_CHAT_IDS: '111222',
      }),
    );

    await cron.runDailyEtlPipeline();

    expect(runsService.enqueue).toHaveBeenCalledWith({
      prompt: SKILL_LEARNING_CONSTANTS.DEFAULT_DAILY_ETL_PROMPT,
      allowedProviders: [...SKILL_LEARNING_CONSTANTS.DEFAULT_DAILY_ETL_ALLOWED_PROVIDERS],
      files: undefined,
      notifyTelegramChatId: 111222,
    });
  });
});
