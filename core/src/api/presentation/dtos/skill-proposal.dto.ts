import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import {
  ESkillProposalReviewStatus,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import type {
  SkillLearningProposalRecord,
  SkillLearningProposalStatus,
} from '../../../contracts/skill/skill-learning.interface';
import { SkillTenantQueryDto } from './skill.dto';

export class SkillProposalQueryDto extends SkillTenantQueryDto {
  @ApiPropertyOptional({
    description: 'Lọc theo trạng thái đề xuất',
    enum: SKILL_LEARNING_CONSTANTS.SKILL_PROPOSAL_STATUSES,
  })
  @IsOptional()
  @IsIn(SKILL_LEARNING_CONSTANTS.SKILL_PROPOSAL_STATUSES)
  status?: SkillLearningProposalStatus;
}

export class SkillProposalResponseDto implements SkillLearningProposalRecord {
  @ApiProperty({ example: '018f23a5-7b12-7000-8000-123456789abc' })
  id: string;

  @ApiProperty({ example: 'default' })
  tenantId: string;

  @ApiProperty({ example: 'template-preserving-etl' })
  skillSlug: string;

  @ApiProperty({ example: 'google_sheets' })
  provider: string;

  @ApiProperty({ example: 'append_rows' })
  toolName: string;

  @ApiProperty({ example: 'a1b2c3d4...' })
  fingerprint: string;

  @ApiProperty({
    example:
      'Khi gọi `google_sheets.append_rows`, ưu tiên sửa tham số: spreadsheetId="abc".',
  })
  proposedRule: string;

  @ApiPropertyOptional({ example: 'spreadsheetId', nullable: true })
  sampleSummary: string | null;

  @ApiProperty({ example: 3 })
  evidenceCount: number;

  @ApiProperty({ enum: SKILL_LEARNING_CONSTANTS.SKILL_PROPOSAL_STATUSES })
  status: SkillLearningProposalStatus;

  @ApiPropertyOptional({ nullable: true })
  notifiedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  reviewedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class AggregateProposalsResponseDto {
  @ApiProperty({ example: 1 })
  createdCount: number;

  @ApiProperty({ type: [SkillProposalResponseDto] })
  proposals: SkillProposalResponseDto[];
}

export class ProposalReviewResponseDto {
  @ApiProperty({
    enum: [
      ESkillProposalReviewStatus.APPROVED,
      ESkillProposalReviewStatus.REJECTED,
    ],
  })
  status:
    | ESkillProposalReviewStatus.APPROVED
    | ESkillProposalReviewStatus.REJECTED;

  @ApiPropertyOptional({ type: SkillProposalResponseDto })
  proposal?: SkillProposalResponseDto;

  @ApiPropertyOptional({ example: 'template-preserving-etl' })
  appliedSkillSlug?: string;
}
