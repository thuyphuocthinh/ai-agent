import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ESkillProposalDecision } from '@agent/core/constants';
import { SkillCatalogService } from '../../../memory/skill/skill-catalog.service';
import { SkillNotFoundException } from '../../../common/errors/skill.exception';
import {
  type ISkillProposalReviewer,
  SKILL_PROPOSAL_REVIEWER,
} from '../../../contracts/skill/skill-learning.interface';
import {
  CreateSkillDto,
  SkillResponseDto,
  SkillTenantQueryDto,
  UpdateSkillDto,
} from '../dtos/skill.dto';
import {
  AggregateProposalsResponseDto,
  ProposalReviewResponseDto,
  SkillProposalQueryDto,
  SkillProposalResponseDto,
} from '../dtos/skill-proposal.dto';
import { ADMIN_API_KEY_HEADER, AdminApiKeyGuard } from '../guards/admin-api-key.guard';
import {
  requireProposalReviewer,
  toProposalReviewHttpResponse,
} from '../utils/skill-proposal-http.util';

@ApiTags('Skills')
@ApiHeader({ name: ADMIN_API_KEY_HEADER, required: true })
@UseGuards(AdminApiKeyGuard)
@Controller('api/skills')
export class SkillController {
  constructor(
    private readonly skills: SkillCatalogService,
    @Optional()
    @Inject(SKILL_PROPOSAL_REVIEWER)
    private readonly proposalReviewer?: ISkillProposalReviewer,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Liệt kê skill của một tenant (kể cả skill đã tắt)' })
  @ApiOkResponse({ type: [SkillResponseDto] })
  list(@Query() query: SkillTenantQueryDto): Promise<SkillResponseDto[]> {
    return this.skills.list(query.tenantId);
  }

  @Post()
  @ApiOperation({ summary: 'Tạo skill (playbook nghiệp vụ) mới' })
  @ApiCreatedResponse({ type: SkillResponseDto })
  @ApiConflictResponse({ description: 'Slug đã tồn tại trong tenant' })
  create(@Body() dto: CreateSkillDto): Promise<SkillResponseDto> {
    return this.skills.create(dto);
  }

  @Get('proposals')
  @ApiOperation({ summary: 'Liệt kê đề xuất cập nhật Skill học từ lịch sử sửa HITL' })
  @ApiOkResponse({ type: [SkillProposalResponseDto] })
  listProposals(
    @Query() query: SkillProposalQueryDto,
  ): Promise<SkillProposalResponseDto[]> {
    return requireProposalReviewer(this.proposalReviewer).listProposals(
      query.status,
      query.tenantId,
    );
  }

  @Post('proposals/aggregate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tổng hợp mẫu sửa tay HITL (>= 3 lần) để tạo đề xuất chờ duyệt',
  })
  @ApiOkResponse({ type: AggregateProposalsResponseDto })
  async aggregateProposals(
    @Query() query: SkillTenantQueryDto,
  ): Promise<AggregateProposalsResponseDto> {
    const proposals = await requireProposalReviewer(
      this.proposalReviewer,
    ).aggregatePendingProposals(query.tenantId);
    return { createdCount: proposals.length, proposals };
  }

  @Post('proposals/:id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Phê duyệt đề xuất và nối quy tắc vào Skill catalog' })
  @ApiOkResponse({ type: ProposalReviewResponseDto })
  @ApiNotFoundResponse({ description: 'Đề xuất không tồn tại' })
  @ApiConflictResponse({ description: 'Đề xuất đã được xử lý trước đó' })
  async approveProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SkillTenantQueryDto,
  ): Promise<ProposalReviewResponseDto> {
    const outcome = await requireProposalReviewer(
      this.proposalReviewer,
    ).reviewProposal(id, ESkillProposalDecision.APPROVE, query.tenantId);
    return toProposalReviewHttpResponse(id, outcome);
  }

  @Post('proposals/:id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Từ chối đề xuất cập nhật Skill' })
  @ApiOkResponse({ type: ProposalReviewResponseDto })
  @ApiNotFoundResponse({ description: 'Đề xuất không tồn tại' })
  @ApiConflictResponse({ description: 'Đề xuất đã được xử lý trước đó' })
  async rejectProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SkillTenantQueryDto,
  ): Promise<ProposalReviewResponseDto> {
    const outcome = await requireProposalReviewer(
      this.proposalReviewer,
    ).reviewProposal(id, ESkillProposalDecision.REJECT, query.tenantId);
    return toProposalReviewHttpResponse(id, outcome);
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Lấy chi tiết skill theo slug (kể cả đã tắt)' })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiNotFoundResponse({ description: 'Không có skill với slug này' })
  async getBySlug(
    @Param('slug') slug: string,
    @Query() query: SkillTenantQueryDto,
  ): Promise<SkillResponseDto> {
    const skill = await this.skills.findBySlug(slug, query.tenantId);
    if (!skill) throw new SkillNotFoundException(slug);
    return skill;
  }

  @Put(':id')
  @ApiOperation({ summary: 'Cập nhật skill (các field bỏ trống giữ nguyên)' })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiNotFoundResponse({ description: 'Skill không tồn tại trong tenant' })
  @ApiConflictResponse({ description: 'Slug mới bị trùng trong tenant' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSkillDto,
    @Query() query: SkillTenantQueryDto,
  ): Promise<SkillResponseDto> {
    return this.skills.update(id, dto, query.tenantId);
  }

  @Patch(':id/toggle')
  @ApiOperation({ summary: 'Bật/tắt skill (đảo trạng thái isActive)' })
  @ApiOkResponse({ type: SkillResponseDto })
  @ApiNotFoundResponse({ description: 'Skill không tồn tại trong tenant' })
  toggle(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SkillTenantQueryDto,
  ): Promise<SkillResponseDto> {
    return this.skills.toggleActive(id, query.tenantId);
  }
}
