import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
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
}
