import type { RunsService } from './runs.service';
import { DailyBriefingCronService } from './daily-briefing.cron';

describe('DailyBriefingCronService', () => {
  let runsService: jest.Mocked<Pick<RunsService, 'enqueue'>>;
  let service: DailyBriefingCronService;

  beforeEach(() => {
    runsService = {
      enqueue: jest.fn().mockResolvedValue({ runId: 'run-cron-1' }),
    };
    service = new DailyBriefingCronService(runsService as unknown as RunsService);
  });

  afterEach(() => {
    delete process.env.TELEGRAM_DAILY_BRIEFING_ENABLED;
    delete process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    delete process.env.TELEGRAM_DAILY_BRIEFING_PROMPT;
    jest.clearAllMocks();
  });

  it('skips when TELEGRAM_DAILY_BRIEFING_ENABLED is not enabled', async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '12345';
    await service.runMorningExecutiveBriefing();
    expect(runsService.enqueue).not.toHaveBeenCalled();
  });

  it('skips when TELEGRAM_ALLOWED_CHAT_IDS has no valid chat id', async () => {
    process.env.TELEGRAM_DAILY_BRIEFING_ENABLED = 'true';
    await service.runMorningExecutiveBriefing();
    expect(runsService.enqueue).not.toHaveBeenCalled();
  });

  it('enqueues executive briefing for the primary allowed Telegram chat id', async () => {
    process.env.TELEGRAM_DAILY_BRIEFING_ENABLED = 'true';
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '111222, 333444';

    await service.runMorningExecutiveBriefing();

    expect(runsService.enqueue).toHaveBeenCalledWith({
      prompt: expect.stringContaining('executive-assistant'),
      notifyTelegramChatId: 111222,
    });
  });
});
