import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { HeadlessRunRecord } from '../../../contracts';
import { RunsService } from '../../application/runs/runs.service';
import { CreateHeadlessRunDto } from '../dtos/headless-run.dto';

@ApiTags('Headless Runs')
@Controller('api/runs')
export class RunsController {
  constructor(private readonly runsService: RunsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Khởi tạo tác vụ chạy ngầm bất đồng bộ (Headless Run)',
    description:
      'Trả ngay 202 Accepted kèm runId, thực thi nền và đẩy kết quả qua webhook HMAC hoặc Telegram.',
  })
  @ApiAcceptedResponse({ description: 'Đã xếp lịch chạy ngầm thành công' })
  @ApiBadRequestResponse({ description: 'Dữ liệu đầu vào không hợp lệ' })
  create(@Body() dto: CreateHeadlessRunDto): Promise<HeadlessRunRecord> {
    return this.runsService.enqueue(dto);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tra cứu trạng thái và kết quả Headless Run theo runId' })
  @ApiOkResponse({ description: 'Thông tin trạng thái hiện tại của run' })
  @ApiNotFoundResponse({ description: 'Không tìm thấy run với mã tương ứng' })
  findOne(@Param('id') id: string): Promise<HeadlessRunRecord> {
    return this.runsService.getRun(id);
  }
}
