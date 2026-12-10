import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Validate,
  ValidateNested,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import { Trim } from '../../../common/decorators/trim.decorator';
import type { RuntimeAttributeValue } from '../../../contracts/session/chat-session.interface';

@ValidatorConstraint({ name: 'runtimeAttributes', async: false })
export class RuntimeAttributesConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    if (value === undefined) return true;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 20) return false;
    return entries.every(([key, val]) => {
      if (!key.trim() || key.length > 64) return false;
      if (typeof val === 'string') return val.length <= 500;
      if (typeof val === 'number') return Number.isFinite(val);
      return typeof val === 'boolean';
    });
  }

  defaultMessage(_args: ValidationArguments): string {
    return 'attributes chỉ nhận tối đa 20 cặp key-value nguyên thủy (string <= 500 chars, finite number, boolean)';
  }
}

export class RuntimeContextDto {
  @ApiPropertyOptional({ example: 'Asia/Ho_Chi_Minh' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ example: 'vi-VN' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  locale?: string;

  @ApiPropertyOptional({ description: 'Chỉ dẫn mức hệ thống từ trusted caller' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  systemInstructions?: string;

  @ApiPropertyOptional({
    description:
      'Cặp key-value mở rộng bất kỳ tùy ứng dụng gọi (currency, channel, tier...)',
    example: { currency: 'VND', channel: 'web' },
  })
  @IsOptional()
  @IsObject()
  @Validate(RuntimeAttributesConstraint)
  attributes?: Record<string, RuntimeAttributeValue>;
}

export class StopTurnRequestDto {
  @ApiProperty({ description: 'UUID phiên chat đang chạy' })
  @IsUUID('all', { message: 'sessionId phải là định dạng UUID' })
  sessionId: string;

  @ApiProperty({ description: 'ID tin nhắn phản hồi đang stream cần dừng' })
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'messageId không được để trống' })
  messageId: string;
}

export class ChatRequestDto {
  @ApiProperty({
    description: 'Nội dung câu hỏi hoặc chỉ thị của người dùng gửi tới engine',
    example: 'Tìm thông tin doanh thu tháng 10 của khách hàng Nguyễn Văn A',
  })
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'prompt không được để trống' })
  prompt: string;

  @ApiPropertyOptional({
    description: 'ID phiên làm việc hiện tại (UUID). Nếu để trống, hệ thống sẽ tự sinh phiên mới.',
    example: '5f1d6a0e-8b0c-4a53-9d0b-1c2d3e4f5a6b',
  })
  @IsOptional()
  @IsUUID('all', { message: 'sessionId phải là định dạng UUID' })
  sessionId?: string;

  @ApiPropertyOptional({
    description: 'Mã định danh Fixed Workflow muốn thực thi trực tiếp (bỏ qua Dynamic Supervisor).',
    example: 'customer-support',
  })
  @Trim()
  @IsOptional()
  @IsString()
  workflowId?: string;

  @ApiPropertyOptional({
    description: 'Đường dẫn công khai hoặc Pre-signed URL của ảnh cần phân tích (khuyên dùng Direct-to-Cloud).',
    example: 'https://storage.mycompany.com/temp/invoices/inv-001.jpg',
  })
  @Trim()
  @IsOptional()
  @IsUrl(
    { require_protocol: true, protocols: ['http', 'https'], require_tld: false },
    { message: 'imageUrl phải là một URL hợp lệ bắt đầu bằng http:// hoặc https://' },
  )
  imageUrl?: string;

  @ApiPropertyOptional({
    description: 'Dữ liệu ảnh dạng Base64 nếu gửi trực tiếp qua API (data:image/... hoặc raw base64).',
    example: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...',
  })
  @IsOptional()
  @IsString({ message: 'imageBase64 phải là chuỗi ký tự base64' })
  imageBase64?: string;

  @ApiPropertyOptional({
    description: 'Danh sách tối đa 5 đường dẫn URL ảnh để bóc tách song song.',
    example: ['https://storage.mycompany.com/temp/invoices/inv-001.jpg'],
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'images phải là một mảng chuỗi URL' })
  @ArrayMaxSize(5, { message: 'Tối đa chỉ được gửi 5 ảnh trong một lượt yêu cầu' })
  @IsUrl(
    { require_protocol: true, protocols: ['http', 'https'], require_tld: false },
    {
      each: true,
      message: 'Mỗi phần tử trong images phải là một URL hợp lệ bắt đầu bằng http:// hoặc https://',
    },
  )
  images?: string[];

  @ApiPropertyOptional({
    description: `Danh sách tối đa ${ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN} đường dẫn URL file đính kèm (.csv, .xlsx) đã upload qua Storage API.`,
    example: ['http://localhost:3000/api/storage/local/attachments/orders.csv'],
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'files phải là một mảng chuỗi URL' })
  @ArrayMaxSize(ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN, {
    message: `Tối đa chỉ được gửi ${ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN} file trong một lượt yêu cầu`,
  })
  @IsUrl(
    { require_protocol: true, protocols: ['http', 'https'], require_tld: false },
    {
      each: true,
      message: 'Mỗi phần tử trong files phải là một URL hợp lệ bắt đầu bằng http:// hoặc https://',
    },
  )
  files?: string[];

  @ApiPropertyOptional({
    description: 'Kênh hội thoại (web, api, telegram, slack). Mặc định là web.',
    example: 'web',
  })
  @Trim()
  @IsOptional()
  @IsString()
  channelType?: string;

  @ApiPropertyOptional({
    description: 'Loại phiên làm việc (web, direct, group). Mặc định đồng bộ theo channelType.',
    example: 'direct',
  })
  @Trim()
  @IsOptional()
  @IsString()
  sessionType?: string;

  @ApiPropertyOptional({
    description: 'Danh sách provider MCP được phép dùng trong lượt chạy này (allowlist tổng quát).',
    example: ['provider_a'],
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'allowedProviders phải là một mảng tên provider' })
  @ArrayNotEmpty({ message: 'allowedProviders không được là mảng rỗng khi đã truyền' })
  @ArrayMaxSize(20, { message: 'Tối đa 20 providers trong allowedProviders' })
  @IsString({ each: true, message: 'Mỗi phần tử trong allowedProviders phải là chuỗi' })
  allowedProviders?: string[];

  @ApiPropertyOptional({
    description: 'Model override tùy chọn cho lượt chạy (chỉ caller nội bộ đáng tin cậy)',
    example: 'claude-sonnet-4-5',
  })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({
    description: 'Bật/tắt bộ tự kiểm tra phản xạ (Critic Reflection) cho lượt chạy này',
  })
  @IsOptional()
  @IsBoolean()
  enableCriticReflection?: boolean;

  @ApiPropertyOptional({ type: RuntimeContextDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RuntimeContextDto)
  runtimeContext?: RuntimeContextDto;
}
