import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import {
  ATTACHMENT_CONSTANTS,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import { Trim } from '../../../common/decorators/trim.decorator';

export class CreateHeadlessRunDto {
  @ApiProperty({ description: 'Nội dung chỉ thị chạy ngầm' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(10_000)
  prompt: string;

  @ApiPropertyOptional({ description: 'Session ID có sẵn để tiếp nối ngữ cảnh' })
  @Trim()
  @IsOptional()
  @IsString()
  sessionId?: string;

  @ApiPropertyOptional({ description: 'User ID sở hữu OAuth credentials' })
  @Trim()
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({ description: 'Workflow cố định muốn gọi' })
  @Trim()
  @IsOptional()
  @IsString()
  workflowId?: string;

  @ApiPropertyOptional({
    description: 'URL Webhook nhận kết quả run.completed / run.approval_required / run.auth_required / run.failed',
  })
  @Trim()
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  callbackUrl?: string;

  @ApiPropertyOptional({ description: 'Chat ID Telegram nhận kết quả khi chạy xong' })
  @IsOptional()
  @IsInt()
  notifyTelegramChatId?: number;

  @ApiPropertyOptional({
    description: `Danh sách tối đa ${ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN} đường dẫn URL file đính kèm (.csv, .xlsx) cho batch ETL`,
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'files phải là một mảng chuỗi URL' })
  @ArrayMaxSize(ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN, {
    message: `Tối đa chỉ được gửi ${ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN} file trong một lượt chạy`,
  })
  @IsUrl(
    { require_protocol: true, protocols: ['http', 'https'], require_tld: false },
    {
      each: true,
      message:
        'Mỗi phần tử trong files phải là một URL hợp lệ bắt đầu bằng http:// hoặc https://',
    },
  )
  files?: string[];

  @ApiPropertyOptional({
    description: 'Danh sách provider MCP được phép dùng trong lượt chạy ngầm',
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'allowedProviders phải là một mảng tên provider' })
  @ArrayNotEmpty({ message: 'allowedProviders không được là mảng rỗng khi đã truyền' })
  @ArrayMaxSize(SKILL_LEARNING_CONSTANTS.MAX_ALLOWED_PROVIDERS_PER_RUN, {
    message: `Tối đa ${SKILL_LEARNING_CONSTANTS.MAX_ALLOWED_PROVIDERS_PER_RUN} providers trong allowedProviders`,
  })
  @IsString({
    each: true,
    message: 'Mỗi phần tử trong allowedProviders phải là chuỗi',
  })
  allowedProviders?: string[];
}
