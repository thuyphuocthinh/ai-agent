import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { SkillMatchService } from './skill-match.service';
import { SkillCatalogService } from './skill-catalog.service';
import { OpenAiEmbeddingProvider } from '../../infrastructure/embedding/openai-embedding.provider';
import { SkillRecord } from './skill.interface';
import {
  CATALOG_DESCRIPTION_MAX_CHARS,
  CATALOG_ENTRY_CHAR_BUDGET,
  formatSkillCatalog,
} from './skill-catalog-format.util';

interface SeedSkillItem {
  slug: string;
  name: string;
  description: string;
  tools: string[];
  tags: string[];
  metadata: { autoLoad: boolean; triggers: string[] };
  instructions: string;
}

const localRequire = createRequire(__filename);
const seedModule = localRequire('../../../scripts/domain-etl-skills.data') as {
  DOMAIN_ETL_SKILLS: SeedSkillItem[];
};

function toSkillRecord(item: SeedSkillItem, idx: number): SkillRecord {
  const now = new Date('2026-12-16T00:00:00Z');
  return {
    id: `domain-skill-${idx}`,
    tenantId: 'default',
    slug: item.slug,
    name: item.name,
    description: item.description,
    instructions: item.instructions,
    tools: item.tools,
    tags: item.tags,
    isActive: true,
    metadata: item.metadata,
    createdAt: now,
    updatedAt: now,
  };
}

describe('Domain ETL Skill Playbooks (AC-24, AC-25, AC-26)', () => {
  const domainSkills = seedModule.DOMAIN_ETL_SKILLS;
  const records = domainSkills.map(toSkillRecord);

  it('defines the 4 required domain playbooks with DuckDB macros and error_rows.csv contract', () => {
    const slugs = domainSkills.map((s) => s.slug);
    expect(slugs).toEqual([
      'bank-statement-reconcile',
      'ecommerce-payout-reconcile',
      'erp-invoice-tax-reconcile',
      'public-admin-timesheet-report',
    ]);
    for (const skill of domainSkills) {
      expect(skill.metadata.autoLoad).toBe(true);
      expect(skill.metadata.triggers.length).toBeGreaterThanOrEqual(4);
      expect(skill.tags.length).toBeGreaterThanOrEqual(5);
      expect(skill.instructions).toContain('error_rows.csv');
      expect(skill.instructions).toContain('source_file');
      expect(skill.instructions).toMatch(/parse_money_smart|parse_date_smart|vn_norm_name/);
    }
  });

  it('renders compact Level 1 catalog within AC-3 budget even with 13 skills', () => {
    const extraCopies = Array.from({ length: 9 }, (_, i) =>
      toSkillRecord({ ...domainSkills[0], slug: `base-skill-${i}` }, 10 + i),
    );
    const catalog = formatSkillCatalog(extraCopies.concat(records));
    const lines = catalog.split('\n');
    const detailLines = lines.filter((l) => l.startsWith('- ') && !l.startsWith('- Skill khác'));
    const detailLength = detailLines.reduce((sum, l) => sum + l.length, 0);

    expect(detailLength).toBeLessThanOrEqual(CATALOG_ENTRY_CHAR_BUDGET);
    for (const line of detailLines) {
      const colonIdx = line.indexOf('): ');
      expect(line.slice(colonIdx + 3).length).toBeLessThanOrEqual(CATALOG_DESCRIPTION_MAX_CHARS);
    }
    expect(lines[lines.length - 1]).toContain('Skill khác (chỉ slug)');
  });

  it('matches all 4 domain prompts + level 7.5 offline on 429 and rejects unrelated prompts', async () => {
    const catalog = { listVisibleActive: jest.fn().mockResolvedValue(records) };
    const embedding = { embed: jest.fn().mockRejectedValue(new Error('429 quota exceeded')) };
    const matcher = new SkillMatchService(
      catalog as unknown as SkillCatalogService,
      embedding as unknown as OpenAiEmbeddingProvider,
    );

    const cases: Array<[string, string]> = [
      [
        'Hãy đối soát sao kê ngân hàng tách cột nợ và có với danh sách ủy nhiệm chi đính kèm',
        'bank-statement-reconcile',
      ],
      [
        'Đối chiếu đơn hàng nhiều SKU trên Shopee và hoàn trả Returns_Adjustment trong file',
        'ecommerce-payout-reconcile',
      ],
      [
        'Đối soát hóa đơn VAT và công nợ nhà cung cấp từ file ERP giữ nguyên mã số thuế',
        'erp-invoice-tax-reconcile',
      ],
      [
        'Tổng hợp bảng chấm công nhân sự và xoay bảng ngang 31 ngày UNPIVOT',
        'public-admin-timesheet-report',
      ],
      [
        'Dùng SQL đối soát danh sách nhà cung cấp người thụ hưởng giữa 2 file đính kèm',
        'erp-invoice-tax-reconcile',
      ],
    ];

    for (const [prompt, expectedSlug] of cases) {
      const matched = await matcher.match(prompt);
      expect(matched.map((m) => m.skill.slug)).toContain(expectedSlug);
    }

    await expect(matcher.match('2 cộng 2 bằng mấy?')).resolves.toEqual([]);
    await expect(matcher.match('xin chào')).resolves.toEqual([]);
  });

  it('includes all 4 Level 8 domain test prompts in data/files/test-prompts.md', () => {
    const promptsPath = path.resolve(__dirname, '../../../../data/files/test-prompts.md');
    const content = fs.readFileSync(promptsPath, 'utf8');
    expect(content).toContain('## Cấp độ 8:');
    for (const num of ['8.1', '8.2', '8.3', '8.4']) {
      expect(content).toContain(`### ${num}`);
    }
  });
});
