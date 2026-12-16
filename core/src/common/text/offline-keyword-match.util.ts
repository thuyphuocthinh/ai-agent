const MIN_TOKEN_LEN = 2;
const MIN_PHRASE_LEN = 4;
const MIN_PLURAL_STEM_LEN = 4;

interface KeywordToken {
  raw: string;
  fold: string;
  accented: boolean;
}

/** Chuẩn hóa văn bản tiếng Việt về chữ thường không dấu, giữ chữ và số. */
export function normalizeVietnameseForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWithAccents(text: string): KeywordToken[] {
  const cleaned = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim();
  if (!cleaned) {
    return [];
  }
  const seen = new Set<string>();
  const tokens: KeywordToken[] = [];
  for (const part of cleaned.split(/\s+/)) {
    const fold = normalizeVietnameseForMatch(part);
    if (fold.length < MIN_TOKEN_LEN) {
      continue;
    }
    const key = `${part}:${fold}`;
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push({ raw: part, fold, accented: part !== fold });
    }
  }
  return tokens;
}

/** Tách các token không trùng lặp có độ dài >= 2 ký tự. */
export function tokenizeOfflineKeywords(text: string): string[] {
  const norm = normalizeVietnameseForMatch(text);
  if (!norm) {
    return [];
  }
  return [...new Set(norm.split(' ').filter((tok) => tok.length >= MIN_TOKEN_LEN))];
}

function foldMatches(promptFold: string, candidateFold: string): boolean {
  if (promptFold === candidateFold) {
    return true;
  }
  if (
    promptFold.length >= MIN_PLURAL_STEM_LEN &&
    candidateFold.length >= MIN_PLURAL_STEM_LEN
  ) {
    return (
      `${promptFold}s` === candidateFold ||
      `${candidateFold}s` === promptFold
    );
  }
  return false;
}

function tokenMatches(promptToken: KeywordToken, candidateToken: KeywordToken): boolean {
  // Nếu cả hai từ đều mang dấu tiếng Việt khác nhau (vd "cộng" vs "công", "bằng" vs "bảng")
  // thì là 2 từ khác nghĩa, không gộp trùng qua bước bỏ dấu.
  if (promptToken.accented && candidateToken.accented && promptToken.raw !== candidateToken.raw) {
    return false;
  }
  return foldMatches(promptToken.fold, candidateToken.fold);
}

/**
 * Chấm điểm khớp offline [0, 1] dùng chung cho `AgentRankingService` & `SkillMatchService`
 * khi OpenAI Embedding API lỗi (429 / timeout). Yêu cầu khớp cụm đích danh hoặc >= 2 token.
 */
export function scoreOfflineKeywordMatch(
  prompt: string,
  candidateTexts: readonly string[],
  triggerPhrases: readonly string[] = [],
): number {
  const normPrompt = normalizeVietnameseForMatch(prompt);
  const promptTokens = tokenizeWithAccents(prompt);
  if (!normPrompt || promptTokens.length === 0) {
    return 0;
  }

  const paddedPrompt = ` ${normPrompt} `;
  let phraseScore = 0;
  for (const phrase of triggerPhrases) {
    const normPhrase = normalizeVietnameseForMatch(phrase);
    if (normPhrase.length >= MIN_PHRASE_LEN && paddedPrompt.includes(` ${normPhrase} `)) {
      const phraseLen = tokenizeOfflineKeywords(normPhrase).length;
      phraseScore = Math.max(phraseScore, Math.min(0.95, 0.7 + phraseLen * 0.05));
    }
  }

  const candidateTokens = tokenizeWithAccents(candidateTexts.join(' '));
  const matchedCount = promptTokens.filter((pt) =>
    candidateTokens.some((ct) => tokenMatches(pt, ct)),
  ).length;

  if (matchedCount >= 2) {
    return Math.max(phraseScore, Math.min(0.85, matchedCount / promptTokens.length));
  }
  return phraseScore;
}
