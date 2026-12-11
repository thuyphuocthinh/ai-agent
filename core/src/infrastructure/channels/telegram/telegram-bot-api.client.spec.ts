import type { IExternalHttpClient } from '../../../contracts/http/external-http-client.interface';
import { ExternalHttpError } from '../../../contracts/http/external-http-client.interface';
import { TelegramBotApiClient } from './telegram-bot-api.client';

describe('TelegramBotApiClient', () => {
  let httpClient: jest.Mocked<IExternalHttpClient>;
  let client: TelegramBotApiClient;

  beforeEach(() => {
    httpClient = {
      requestJson: jest.fn(),
      requestBuffer: jest.fn(),
    };
    client = new TelegramBotApiClient(httpClient);
  });

  it('calls sendMessage via IExternalHttpClient and returns message_id', async () => {
    httpClient.requestJson.mockResolvedValueOnce({
      ok: true,
      result: { message_id: 42 },
    });

    const res = await client.sendMessage('bot-token', 1001, 'Xin chào');
    expect(res).toEqual({ message_id: 42 });
    expect(httpClient.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.telegram.org/botbot-token/sendMessage',
        method: 'POST',
        body: expect.objectContaining({
          chat_id: 1001,
          text: 'Xin chào',
        }),
      }),
    );
  });

  it('ignores "message is not modified" errors on editMessageText', async () => {
    httpClient.requestJson.mockRejectedValueOnce(
      new ExternalHttpError(
        '400',
        'https://api.telegram.org/botbot-token/editMessageText',
        400,
        '{"ok":false,"description":"Bad Request: message is not modified"}',
      ),
    );

    await expect(
      client.editMessageText('bot-token', 1001, 42, 'Same text'),
    ).resolves.toBeUndefined();
  });

  it('downloads Telegram files via getFile + requestBuffer', async () => {
    httpClient.requestJson.mockResolvedValueOnce({
      ok: true,
      result: { file_path: 'documents/file_1.csv' },
    });
    httpClient.requestBuffer.mockResolvedValueOnce(Buffer.from('a,b\n1,2'));

    const downloaded = await client.downloadFile('bot-token', 'file-id-1');
    expect(downloaded.filePath).toBe('documents/file_1.csv');
    expect(downloaded.buffer.toString('utf8')).toBe('a,b\n1,2');
    expect(httpClient.requestBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.telegram.org/file/botbot-token/documents/file_1.csv',
      }),
    );
  });
});
