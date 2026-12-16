import { Injectable, Logger, Optional } from '@nestjs/common';
import { CachedService } from '../../infrastructure/redis/cached.service';
import { CACHE } from '../../constants/cache.constant';
import { traceable } from 'langsmith/traceable';
import {
  CHARS_PER_TOKEN_ESTIMATE,
  OPENAI_EMBEDDING_MODEL,
  OpenAiEmbeddingProvider,
} from '../../infrastructure/embedding/openai-embedding.provider';
import {
  ISkillMatch,
  ISkillMatcher,
} from '../../contracts/skill/skill-matcher.interface';
import { attachEmbeddingCostMetadata } from '../../common/text/llm-cost.util';
import { cosineSimilarity } from '../../common/cosine-similarity.util';
import {
  readSkillAutoloadConfig,
  SkillAutoloadConfig,
} from '../../common/skill-autoload.config';
import { withTimeout } from '../../common/async/with-timeout.util';
import { scoreOfflineKeywordMatch } from '../../common/text/offline-keyword-match.util';
import { DEFAULT_SKILL_TENANT_ID, SkillCatalogService } from './skill-catalog.service';
import { buildSkillEmbeddingText } from './skill-embedding-text.util';
import { SkillRecord } from './skill.interface';

interface CachedVector {
  updatedAtMs: number;
  vector: number[];
}

// Tự nạp skill theo độ khớp: so khớp prompt của lượt chạy với mô tả skill bằng
// embedding. Skill do admin soạn nên đáng tin ngay (khác cơ chế tự học đã gỡ),
// chỉ cần đủ liên quan. Vector skill được cache trong process theo
// (id, updatedAt) nên mỗi lượt thường chỉ tốn thêm 1 embedding cho prompt.
@Injectable()
export class SkillMatchService implements ISkillMatcher {
  private readonly logger = new Logger(SkillMatchService.name);
  private readonly vectorCache = new Map<string, CachedVector>();

  constructor(
    private readonly catalog: SkillCatalogService,
    private readonly embeddingProvider: OpenAiEmbeddingProvider,
    @Optional()
    private readonly cachedService?: CachedService,
  ) {}

  // Thử embedding trước; khi lỗi/timeout rơi về offline keyword fallback (AC-23).
  async match(
    prompt: string,
    tenantId = DEFAULT_SKILL_TENANT_ID,
  ): Promise<ISkillMatch[]> {
    const config = readSkillAutoloadConfig();
    const text = prompt.trim();
    if (!config.enabled || !text) return [];

    const candidates = (await this.catalog.listVisibleActive(tenantId)).filter(
      (skill) => skill.metadata?.autoLoad !== false,
    );
    if (candidates.length === 0) return [];

    try {
      const promptVector = await withTimeout(
        this.embedPromptAndMissingSkills(text, candidates),
        config.timeoutMs,
        `skill match timed out after ${config.timeoutMs}ms`,
      );
      return this.selectTopMatches(
        candidates,
        (skill) => cosineSimilarity(promptVector, this.vectorCache.get(skill.id)!.vector),
        config,
      );
    } catch (error) {
      return this.matchOffline(text, candidates, config, error as Error);
    }
  }

  private selectTopMatches(
    candidates: readonly SkillRecord[],
    scoreFn: (skill: SkillRecord) => number,
    config: SkillAutoloadConfig,
  ): ISkillMatch[] {
    return candidates
      .map((skill) => ({ skill, score: scoreFn(skill) }))
      .filter((m) => m.score >= config.minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, config.maxSkills);
  }

  private matchOffline(
    prompt: string,
    candidates: readonly SkillRecord[],
    config: SkillAutoloadConfig,
    error: Error,
  ): ISkillMatch[] {
    const matches = this.selectTopMatches(
      candidates,
      (skill) => scoreSkillOffline(prompt, skill),
      config,
    );
    const summary = matches
      .map((m) => `${m.skill.slug}:${m.score.toFixed(2)}`)
      .join(', ');
    this.logger.warn(
      `Skill embedding lỗi (${error.message}), offline fallback khớp ${matches.length} skill: [${summary}]`,
    );
    return matches;
  }

  // Một lần gọi embedding cho [prompt, ...skill chưa có vector hợp lệ]. Cache
  // được ghi ngay cả khi lần gọi này quá timeout, để lượt sau không phải tính lại.
  private async embedPromptAndMissingSkills(
    prompt: string,
    candidates: SkillRecord[],
  ): Promise<number[]> {
    const missingCandidates: SkillRecord[] = [];
    for (const skill of candidates) {
      const updatedAtMs = this.getSkillUpdatedAtMs(skill);
      const cached = this.vectorCache.get(skill.id);
      if (!cached || cached.updatedAtMs !== updatedAtMs) {
        missingCandidates.push(skill);
      }
    }

    const missing: SkillRecord[] = [];
    if (this.cachedService && missingCandidates.length > 0) {
      await Promise.all(
        missingCandidates.map(async (skill) => {
          const updatedAtMs = this.getSkillUpdatedAtMs(skill);
          const cacheKey = CACHE.SKILLS.KEYS.VECTOR(skill.id, updatedAtMs);
          const cachedVector = await this.cachedService!.get<number[]>(cacheKey);
          if (cachedVector && Array.isArray(cachedVector) && cachedVector.length > 0) {
            this.vectorCache.set(skill.id, {
              updatedAtMs,
              vector: cachedVector,
            });
          } else {
            missing.push(skill);
          }
        }),
      );
    } else {
      missing.push(...missingCandidates);
    }

    const texts = [prompt, ...missing.map(buildSkillEmbeddingText)];
    const estimatedTokens = Math.ceil(
      texts.reduce((sum, t) => sum + t.length, 0) / CHARS_PER_TOKEN_ESTIMATE,
    );

    const embed = traceable(
      async () => {
        const vectors = await this.embeddingProvider.embed(texts);
        attachEmbeddingCostMetadata(OPENAI_EMBEDDING_MODEL, estimatedTokens);
        return vectors;
      },
      { name: 'skill-match.embed', run_type: 'llm' },
    );
    const vectors = await embed();

    if (vectors.length !== texts.length) {
      throw new Error(
        `embedding trả ${vectors.length} vector cho ${texts.length} văn bản`,
      );
    }
    const [promptVector, ...skillVectors] = vectors;
    missing.forEach((skill, i) => {
      const vec = skillVectors[i];
      const updatedAtMs = this.getSkillUpdatedAtMs(skill);
      this.vectorCache.set(skill.id, {
        updatedAtMs,
        vector: vec,
      });
      if (this.cachedService) {
        const cacheKey = CACHE.SKILLS.KEYS.VECTOR(skill.id, updatedAtMs);
        this.cachedService
          .set(cacheKey, vec, CACHE.SKILLS.SETTINGS.VECTOR_TTL)
          .catch(() => {});
      }
    });
    return promptVector;
  }

  private getSkillUpdatedAtMs(skill: SkillRecord): number {
    if (skill.updatedAt instanceof Date) {
      return skill.updatedAt.getTime();
    }
    return new Date(skill.updatedAt).getTime();
  }
}

function scoreSkillOffline(prompt: string, skill: SkillRecord): number {
  const rawTriggers = skill.metadata ? skill.metadata.triggers : undefined;
  const triggers = Array.isArray(rawTriggers)
    ? rawTriggers.filter((v): v is string => typeof v === 'string')
    : [];
  const candidateTexts = [skill.name, skill.slug.replace(/[-_]+/g, ' ')].concat(
    skill.tags,
    triggers,
  );
  return scoreOfflineKeywordMatch(prompt, candidateTexts, triggers);
}
