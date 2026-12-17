import {
  Controller,
  Post,
  Put,
  Get,
  Body,
  Param,
  Query,
  Headers,
  Inject,
  HttpCode,
  HttpStatus,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiOkResponse, ApiConsumes } from '@nestjs/swagger';
import type { IncomingMessage, ServerResponse } from 'http';
import { IStorageService, STORAGE_SERVICE } from '../../../contracts';
import { PresignedUrlRequestDto, PresignedUrlResponseDto } from '../dtos/presigned-url.dto';
import { BypassTransform } from '../decorators/bypass-transform.decorator';

@ApiTags('Storage')
@Controller('api/storage')
export class StorageController {
  constructor(
    @Inject(STORAGE_SERVICE)
    private readonly storageService: IStorageService,
  ) {}

  @Post('presigned-url')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sinh Pre-signed URL để tải tệp hoặc ảnh tài liệu trực tiếp lên Cloud Storage',
    description:
      'Hỗ trợ ảnh (PNG, JPEG, WEBP, GIF) và file dữ liệu (.csv, .xlsx). Trả về uploadUrl (PUT) và publicUrl.',
  })
  @ApiOkResponse({ type: PresignedUrlResponseDto })
  async createPresignedUrl(
    @Body() dto: PresignedUrlRequestDto,
  ): Promise<PresignedUrlResponseDto> {
    return this.storageService.createPresignedUploadUrl(dto);
  }

  @Put('local/:folder/:filename')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes(
    'application/octet-stream',
    'image/*',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/json',
    'application/x-ndjson',
    'application/jsonl',
    'application/xml',
    'text/xml',
    'application/zip',
    'application/x-zip-compressed',
    'application/pdf',
  )
  async uploadLocalFile(
    @Param('folder') folder: string,
    @Param('filename') filename: string,
    @Headers('content-type') contentType: string = 'application/octet-stream',
    @Req() req: IncomingMessage,
    @Query('token') token?: string,
    @Query('expires') expires?: string,
  ): Promise<{ status: string; key: string }> {
    const key = `${folder}/${filename}`;
    if (this.storageService.verifySignedAccess) {
      this.storageService.verifySignedAccess(key, token, expires);
    }
    return this.storageService.saveStream(key, req, contentType);
  }

  @Get('local/:folder/:filename')
  @BypassTransform()
  async getLocalFile(
    @Param('folder') folder: string,
    @Param('filename') filename: string,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query('token') token?: string,
    @Query('expires') expires?: string,
  ): Promise<StreamableFile> {
    const key = `${folder}/${filename}`;
    if (this.storageService.verifySignedAccess) {
      this.storageService.verifySignedAccess(key, token, expires);
    }
    const file = await this.storageService.getFile(key);
    res.setHeader('Content-Type', file.contentType);
    return new StreamableFile(file.buffer);
  }
}
