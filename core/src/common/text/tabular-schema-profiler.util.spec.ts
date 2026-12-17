import * as zlib from 'node:zlib';
import {
  deriveDuckDbTableNames,
  profileTabularFile,
  profileTabularFileAsync,
  resolveTabularFormat,
} from './tabular-schema-profiler.util';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipEntryRecords(
  name: string,
  content: string,
  offset: number,
): { localHeader: Buffer; compressedBuf: Buffer; cdEntry: Buffer } {
  const nameBuf = Buffer.from(name, 'utf8');
  const rawBuf = Buffer.from(content, 'utf8');
  const compressedBuf = zlib.deflateRawSync(rawBuf);
  const crc = crc32(rawBuf);

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compressedBuf.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const cdEntry = Buffer.alloc(46 + nameBuf.length);
  cdEntry.writeUInt32LE(0x02014b50, 0);
  cdEntry.writeUInt16LE(20, 4);
  cdEntry.writeUInt16LE(20, 6);
  cdEntry.writeUInt16LE(8, 10);
  cdEntry.writeUInt32LE(crc, 16);
  cdEntry.writeUInt32LE(compressedBuf.length, 20);
  cdEntry.writeUInt32LE(rawBuf.length, 24);
  cdEntry.writeUInt16LE(nameBuf.length, 28);
  cdEntry.writeUInt32LE(offset, 42);
  nameBuf.copy(cdEntry, 46);

  return { localHeader, compressedBuf, cdEntry };
}

/**
 * Dựng file ZIP hợp lệ trong bộ nhớ dùng node:zlib (deflateRawSync) để test .xlsx
 * mà không cần phụ thuộc SheetJS hay fixture nhị phân khó đọc.
 */
function buildInMemoryZip(files: Record<string, string>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const rec = buildZipEntryRecords(name, content, offset);
    localChunks.push(rec.localHeader, rec.compressedBuf);
    cdChunks.push(rec.cdEntry);
    offset += rec.localHeader.length + rec.compressedBuf.length;
  }

  const cdBuffer = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  const totalFiles = Object.keys(files).length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(totalFiles, 8);
  eocd.writeUInt16LE(totalFiles, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuffer, eocd]);
}

function buildDataDescriptorZip(files: Record<string, string>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x08, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressedBuf.length, 8);
    descriptor.writeUInt32LE(rawBuf.length, 12);

    const cdEntry = Buffer.alloc(46 + nameBuf.length);
    cdEntry.writeUInt32LE(0x02014b50, 0);
    cdEntry.writeUInt16LE(20, 4);
    cdEntry.writeUInt16LE(20, 6);
    cdEntry.writeUInt16LE(0x08, 8);
    cdEntry.writeUInt16LE(8, 10);
    cdEntry.writeUInt32LE(crc, 16);
    cdEntry.writeUInt32LE(0, 20);
    cdEntry.writeUInt32LE(rawBuf.length, 24);
    cdEntry.writeUInt16LE(nameBuf.length, 28);
    cdEntry.writeUInt32LE(offset, 42);
    nameBuf.copy(cdEntry, 46);

    localChunks.push(localHeader, compressedBuf, descriptor);
    cdChunks.push(cdEntry);
    offset += localHeader.length + compressedBuf.length + descriptor.length;
  }

  const cdBuffer = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  const totalFiles = Object.keys(files).length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(totalFiles, 8);
  eocd.writeUInt16LE(totalFiles, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, cdBuffer, eocd]);
}

describe('tabular-schema-profiler.util', () => {
  it('resolves supported tabular formats cleanly', () => {
    expect(resolveTabularFormat('orders.csv', 'application/octet-stream')).toBe('csv');
    expect(resolveTabularFormat('report.tsv', 'text/tab-separated-values')).toBe('tsv');
    expect(
      resolveTabularFormat(
        'ledger.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).toBe('xlsx');
    expect(resolveTabularFormat('legacy.xls', 'application/vnd.ms-excel')).toBe('xls');
    expect(resolveTabularFormat('invoice.png', 'image/png')).toBe('other');
  });

  it('profiles CSV with BOM stripping, quoted commas, rowCount and <=3 sampleRows', () => {
    const csv = Buffer.from(
      '\uFEFForder_id,customer,amount\nDH01,"Nguyen, An",100000\nDH02,"Le, Binh",200000\nDH03,Cuong,300000\nDH04,Dung,400000\n',
      'utf8',
    );
    const summary = profileTabularFile('orders.csv', 'text/csv', csv, 3);

    expect(summary).toEqual({
      format: 'csv',
      columns: ['order_id', 'customer', 'amount'],
      rowCount: 4,
      sqlTables: ['orders'],
      sampleRows: [
        ['DH01', 'Nguyen, An', '100000'],
        ['DH02', 'Le, Binh', '200000'],
        ['DH03', 'Cuong', '300000'],
      ],
    });
  });

  it('profiles TSV with tab delimiter', () => {
    const tsv = Buffer.from('sku\tqty\tprice\nSKU-1\t5\t12000\n', 'utf8');
    const summary = profileTabularFile('stock.tsv', 'text/tab-separated-values', tsv, 3);

    expect(summary).toEqual({
      format: 'tsv',
      columns: ['sku', 'qty', 'price'],
      rowCount: 1,
      sqlTables: ['stock'],
      sampleRows: [['SKU-1', '5', '12000']],
    });
  });

  it('profiles valid OOXML .xlsx zip buffer for sheetNames, columns, rowCount, and sampleRows', () => {
    const xlsxBuffer = buildInMemoryZip({
      'xl/workbook.xml':
        '<workbook><sheets><sheet name="DoanhThu" sheetId="1"/><sheet name="TongHop" sheetId="2"/></sheets></workbook>',
      'xl/sharedStrings.xml':
        '<sst><si><t>ma_don</t></si><si><t>khach_hang</t></si><si><t>tong_tien</t></si><si><t>Cong ty A</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData>' +
        '<row r="1"><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="s"><v>2</v></c></row>' +
        '<row r="2"><c t="inlineStr"><is><t>DH-101</t></is></c><c t="s"><v>3</v></c><c><v>500000</v></c></row>' +
        '<row r="3"><c t="inlineStr"><is><t>DH-102</t></is></c><c t="inlineStr"><is><t>Cong ty B</t></is></c><c><v>750000</v></c></row>' +
        '</sheetData></worksheet>',
    });

    const summary = profileTabularFile(
      'doanh_thu.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      xlsxBuffer,
      3,
    );

    expect(summary).toEqual({
      format: 'xlsx',
      sheetNames: ['DoanhThu', 'TongHop'],
      columns: ['ma_don', 'khach_hang', 'tong_tien'],
      rowCount: 2,
      sqlTables: ['doanh_thu__DoanhThu', 'doanh_thu__TongHop'],
      sampleRows: [
        ['DH-101', 'Cong ty A', '500000'],
        ['DH-102', 'Cong ty B', '750000'],
      ],
    });
  });

  it('returns safe parseWarning for legacy .xls and corrupted .xlsx without throwing', () => {
    const xls = profileTabularFile('old.xls', 'application/vnd.ms-excel', Buffer.from([0xd0, 0xcf]));
    expect(xls?.format).toBe('xls');
    expect(xls?.parseWarning).toContain('nhị phân cũ');

    const badXlsx = profileTabularFile(
      'broken.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      Buffer.from('not-a-zip'),
    );
    expect(badXlsx?.format).toBe('xlsx');
    expect(badXlsx?.parseWarning).toContain('Không đọc được');
  });

  it('returns undefined for non-tabular files', () => {
    expect(profileTabularFile('receipt.png', 'image/png', Buffer.from([1, 2, 3]))).toBeUndefined();
  });

  it('profiles semicolon CSV with BOM, banner rows, multiline quotes, and leading zeros', () => {
    const csv = Buffer.from(
      '\uFEFFBẢNG KÊ ỦY NHIỆM CHI ERP\n' +
        '"Ghi chú: file ERP xuất ;"\n' +
        'voucher_id;bank_account;note\n' +
        'UNC-01;0011004120002;"Dòng 1\nDòng 2"\n' +
        'UNC-02;9704366801230001;OK\n',
      'utf8',
    );
    const summary = profileTabularFile('erp.csv', 'text/csv', csv, 3);

    expect(summary).toEqual({
      format: 'csv',
      detectedDelimiter: ';',
      headerRowIndex: 2,
      columns: ['voucher_id', 'bank_account', 'note'],
      rowCount: 2,
      sqlTables: ['erp'],
      sampleRows: [
        ['UNC-01', '0011004120002', 'Dòng 1\nDòng 2'],
        ['UNC-02', '9704366801230001', 'OK'],
      ],
    });
  });

  it('profiles multi-sheet .xlsx via workbook.xml.rels and aligns sparse r="C..." cells asynchronously', async () => {
    const xlsxBuffer = buildInMemoryZip({
      'xl/workbook.xml':
        '<workbook><sheets>' +
        '<sheet name="Orders_Raw" sheetId="1" r:id="rId1"/>' +
        '<sheet name="Returns" sheetId="2" r:id="rId2"/>' +
        '</sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships>' +
        '<Relationship Id="rId1" Target="worksheets/sheet_orders.xml"/>' +
        '<Relationship Id="rId2" Target="worksheets/sheet_returns.xml"/>' +
        '</Relationships>',
      'xl/worksheets/sheet_orders.xml':
        '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>BANNER TITLE</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>order_id</t></is></c><c r="B2" t="inlineStr"><is><t>sku</t></is></c><c r="C2" t="inlineStr"><is><t>qty</t></is></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>DH-1</t></is></c><c r="C3"><v>5</v></c></row>' +
        '</sheetData></worksheet>',
      'xl/worksheets/sheet_returns.xml':
        '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>order_id</t></is></c><c r="B1" t="inlineStr"><is><t>reason</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>DH-9</t></is></c><c r="B2" t="inlineStr"><is><t>Hủy</t></is></c></row>' +
        '</sheetData></worksheet>',
    });

    const summary = await profileTabularFileAsync(
      'multi.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      xlsxBuffer,
      2,
    );

    expect(summary).toBeDefined();
    if (!summary) return;
    expect(summary.headerRowIndex).toBe(1);
    expect(summary.columns).toEqual(['order_id', 'sku', 'qty']);
    expect(summary.sampleRows).toEqual([['DH-1', '', '5']]);
    expect(summary.sheetSchemas).toHaveLength(2);
    expect(summary.sheetSchemas?.[1]).toMatchObject({
      sheetName: 'Returns',
      columns: ['order_id', 'reason'],
      rowCount: 1,
    });
  });

  it('extracts .xlsx entries compressed with Bit 3 Data Descriptor (compressedSize === 0)', async () => {
    const zipBuffer = buildDataDescriptorZip({
      'xl/workbook.xml':
        '<workbook><sheets><sheet name="SheetA" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>col_a</t></is></c><c r="B1" t="inlineStr"><is><t>col_b</t></is></c></row>' +
        '<row r="2"><c r="A2"><v>10</v></c><c r="B2"><v>20</v></c></row>' +
        '</sheetData></worksheet>',
    });

    const summary = await profileTabularFileAsync('streamed.xlsx', '', zipBuffer, 2);
    expect(summary).toBeDefined();
    if (!summary) return;
    expect(summary.columns).toEqual(['col_a', 'col_b']);
    expect(summary.sampleRows).toEqual([['10', '20']]);
  });

  it('derives DuckDB table names matching Rust loader for digit-prefixed UUIDs and multi-sheet files', () => {
    expect(deriveDuckDbTableNames('5a081dfe-2b25-44b6-be53-dca2ef7f09a5.csv')).toEqual([
      't_5a081dfe_2b25_44b6_be53_dca2ef7f09a5',
    ]);
    expect(
      deriveDuckDbTableNames('enterprise_orders_2500_dirty.xlsx', [
        'Orders_Raw',
        'Returns Adjustment',
      ]),
    ).toEqual([
      'enterprise_orders_2500_dirty__Orders_Raw',
      'enterprise_orders_2500_dirty__Returns_Adjustment',
    ]);
  });

  it('resolves .pdf format and derives default DuckDB table names cleanly', async () => {
    expect(resolveTabularFormat('bank_stmt.pdf', 'application/pdf')).toBe('pdf');
    const summary = await profileTabularFileAsync(
      'bank_stmt.pdf',
      'application/pdf',
      Buffer.from('%PDF-1.4\n'),
      2,
    );
    expect(summary).toMatchObject({
      format: 'pdf',
      sqlTables: ['bank_stmt__table', 'bank_stmt__lines'],
    });
  });
});
