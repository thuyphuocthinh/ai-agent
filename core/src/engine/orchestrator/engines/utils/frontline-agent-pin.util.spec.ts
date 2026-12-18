import type { AvailableAgentDto } from '../../../../contracts/dtos/supervisor.dto';
import type { ICapabilityProfile } from '../../../../contracts/engine/tool-execution-guard.interface';
import {
  preserveRequiredFrontlineAgents,
  shouldPinComputeProvider,
} from './frontline-agent-pin.util';

describe('frontline-agent-pin.util', () => {
  const connectedAgents: AvailableAgentDto[] = [
    {
      provider: 'sql_server',
      label: 'SQL Server',
      description: 'Database SQL Server',
      connected: true,
    },
    {
      provider: 'google_sheets',
      label: 'Google Sheets',
      description: 'Bảng tính Google Sheets',
      connected: true,
    },
    {
      provider: 'compute',
      label: 'Python Compute',
      description: 'Sandbox Python',
      connected: true,
    },
    {
      provider: 'etl',
      label: 'Declarative ETL (DuckDB)',
      description: 'DuckDB ETL',
      connected: true,
    },
    {
      provider: 'browser',
      label: 'Browser Automation',
      description: 'Trình duyệt tự động',
      connected: true,
    },
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('AC-21: không pin compute/etl cho prompt DB/Sheets dù có "dữ liệu", "thống kê", "bảng tính" khi không có file', () => {
    const prompt =
      'Thống kê dữ liệu đơn hàng tháng 3 từ SQL Server rồi ghi sang bảng tính Google Sheets';
    expect(shouldPinComputeProvider(prompt, false)).toBe(false);

    const selected = [connectedAgents[0], connectedAgents[1]];
    const result = preserveRequiredFrontlineAgents(
      selected,
      connectedAgents,
      prompt,
      false,
    );
    expect(result.map((a) => a.provider)).toEqual([
      'sql_server',
      'google_sheets',
    ]);
  });

  it('AC-21: pin compute khi không đính kèm file nhưng gọi đích danh python/biểu đồ', () => {
    const prompt = 'Chạy script python vẽ biểu đồ doanh thu theo quý';
    expect(shouldPinComputeProvider(prompt, false)).toBe(true);

    const result = preserveRequiredFrontlineAgents(
      [connectedAgents[0]],
      connectedAgents,
      prompt,
      false,
    );
    expect(result.map((a) => a.provider)).toEqual(['sql_server', 'compute']);
  });

  it('AC-21: ưu tiên etl và loại bỏ compute khi hasAttachedFiles=true có ý định JOIN/đối soát', () => {
    const result = preserveRequiredFrontlineAgents(
      [connectedAgents[2]],
      connectedAgents,
      'JOIN 2 bảng đính kèm đối soát chênh lệch theo order_id',
      true,
    );
    expect(result.map((a) => a.provider)).toEqual(['etl']);
  });

  it('AC-21: chọn compute fallback và loại bỏ etl khi hasAttachedFiles=true cần chuẩn hóa không có SQL', () => {
    const result = preserveRequiredFrontlineAgents(
      [connectedAgents[3]],
      connectedAgents,
      'Gộp file đính kèm, chuẩn hóa và lọc dòng lỗi ra error_rows.csv',
      true,
    );
    expect(result.map((a) => a.provider)).toEqual(['compute']);
  });

  it('AC-21: chỉ giữ etl khi prompt SQL có nhắc app đích (Google Drive/Sheets) và giữ cả 2 khi có python/chart/enableIpc', () => {
    const sqlWithDestination = preserveRequiredFrontlineAgents(
      [],
      connectedAgents,
      'Dùng SQL đối soát 2 file đính kèm và upload error_rows.csv lên Google Drive',
      true,
    );
    expect(sqlWithDestination.map((a) => a.provider)).toEqual(['etl']);

    const sqlWithPython = preserveRequiredFrontlineAgents(
      [],
      connectedAgents,
      'JOIN 2 bảng đối soát rồi dùng python vẽ biểu đồ',
      true,
    );
    expect(sqlWithPython.map((a) => a.provider).sort()).toEqual(['compute', 'etl']);
  });

  it('AC-24: hỗ trợ thêm capability profile tùy biến mà không sửa logic frontline-agent-pin', () => {
    const customProfiles: ICapabilityProfile[] = [
      {
        provider: 'browser',
        pinOnAttachedFiles: false,
        explicitIntentPattern: /\b(mở trang|trình duyệt|crawl)\b/i,
        executionToolNames: ['browser_navigate'],
        executionSchemaKeys: ['url'],
        quotaLimits: { exec: 5 },
        expectedTurnOutputs: [],
        guidancePrompt: '[BROWSER GUIDANCE]',
      },
    ];

    const result = preserveRequiredFrontlineAgents(
      [connectedAgents[0]],
      connectedAgents,
      'Mở trang web đối tác để kiểm tra bảng giá',
      false,
      customProfiles,
    );
    expect(result.map((a) => a.provider)).toEqual(['sql_server', 'browser']);
  });

  it('nhận diện đúng ranh giới Unicode tiếng Việt (đối soát / đối chiếu / xlsx) và file .pdf ưu tiên etl', () => {
    const vnReconcile = preserveRequiredFrontlineAgents(
      [connectedAgents[2]],
      connectedAgents,
      'Hãy đối soát sao kê ngân hàng và lọc dòng lỗi ra error_rows.csv',
      true,
    );
    expect(vnReconcile.map((a) => a.provider)).toEqual(['etl']);

    const vnXlsx = preserveRequiredFrontlineAgents(
      [connectedAgents[2]],
      connectedAgents,
      'Đối chiếu đơn hàng trong file enterprise_orders_2500_dirty.xlsx',
      true,
    );
    expect(vnXlsx.map((a) => a.provider)).toEqual(['etl']);

    const pdfScan = preserveRequiredFrontlineAgents(
      [connectedAgents[2]],
      connectedAgents,
      'Kiểm tra dữ liệu trong file đính kèm giúp tôi',
      true,
      undefined,
      [{ url: 'http://localhost:3000/api/storage/local/att/scan.pdf', name: 'scan.pdf' }],
    );
    expect(pdfScan.map((a) => a.provider)).toEqual(['etl']);
  });
});
