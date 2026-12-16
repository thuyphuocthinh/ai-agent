import {
  normalizeVietnameseForMatch,
  scoreOfflineKeywordMatch,
  tokenizeOfflineKeywords,
} from './offline-keyword-match.util';

describe('offline-keyword-match.util', () => {
  describe('normalizeVietnameseForMatch', () => {
    it('strips diacritics, converts đ/Đ to d, and collapses separators', () => {
      expect(
        normalizeVietnameseForMatch('  ĐỐI SOÁT Công-Nợ & Hóa Đơn!  '),
      ).toBe('doi soat cong no hoa don');
    });
  });

  describe('tokenizeOfflineKeywords', () => {
    it('deduplicates tokens with length >= 2', () => {
      expect(tokenizeOfflineKeywords('SQL sql a 12 ghi')).toEqual([
        'sql',
        '12',
        'ghi',
      ]);
    });
  });

  describe('scoreOfflineKeywordMatch', () => {
    it('boosts exact trigger phrase match to >= 0.7 even with diacritic mismatch', () => {
      const score = scoreOfflineKeywordMatch(
        'Hãy giúp tôi đối soát công nợ tháng 12',
        ['Kế toán', 'Đối soát'],
        ['đối soát công nợ'],
      );
      expect(score).toBeGreaterThanOrEqual(0.7);
    });

    it('scores multi-token overlap >= 2 across accents and English plurals', () => {
      const score = scoreOfflineKeywordMatch('xuat hoa don excel', [
        'Xuất hóa đơn bán hàng sang file Excel',
      ]);
      expect(score).toBeGreaterThanOrEqual(0.5);
    });

    it('returns 0 for unrelated math or greeting prompts', () => {
      expect(
        scoreOfflineKeywordMatch(
          '2 cộng 2 bằng mấy?',
          ['Chuẩn hóa file Excel kế toán', 'Công nợ & Bảng chấm công', 'etl'],
          ['đối soát công nợ'],
        ),
      ).toBe(0);
      expect(
        scoreOfflineKeywordMatch('xin chào bạn', ['Google Drive', 'upload file']),
      ).toBe(0);
    });
  });
});
