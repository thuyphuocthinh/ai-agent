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
  BadRequestException,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiOkResponse, ApiConsumes } from '@nestjs/swagger';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  ARTIFACT_TMP_MANAGER,
  type IArtifactTmpManager,
  IStorageService,
  STORAGE_SERVICE,
} from '../../../contracts';
import {
  filterDownloadableTurnArtifacts,
  resolveDownloadableArtifactContentType,
} from '../../../common/text/turn-artifact-download.util';
import { PresignedUrlRequestDto, PresignedUrlResponseDto } from '../dtos/presigned-url.dto';
import { BypassTransform } from '../decorators/bypass-transform.decorator';

@ApiTags('Storage')
@Controller('api/storage')
export class StorageController {
  constructor(
    @Inject(STORAGE_SERVICE)
    private readonly storageService: IStorageService,
    @Optional()
    @Inject(ARTIFACT_TMP_MANAGER)
    private readonly tmpManager?: IArtifactTmpManager,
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

  @Get('artifacts/:turnId')
  @ApiOperation({
    summary: 'Liệt kê danh sách tệp kết quả đầu ra có thể tải về của một turn',
  })
  async listTurnArtifacts(@Param('turnId') turnId: string): Promise<{
    turnId: string;
    files: Array<{ filename: string; contentType: string; downloadUrl: string }>;
  }> {
    if (!this.tmpManager) {
      throw new ServiceUnavailableException('Kho artifact tạm chưa sẵn sàng.');
    }
    let rawFiles: string[];
    try {
      rawFiles = await this.tmpManager.listTurnFiles(turnId);
    } catch {
      throw new BadRequestException(`turnId "${turnId}" không hợp lệ.`);
    }
    const downloadable = filterDownloadableTurnArtifacts(rawFiles);
    return {
      turnId,
      files: downloadable.map((name) => ({
        filename: name,
        contentType:
          resolveDownloadableArtifactContentType(name) ?? 'application/octet-stream',
        downloadUrl: `/api/storage/artifacts/${encodeURIComponent(turnId)}/${encodeURIComponent(name)}`,
      })),
    };
  }

  @Get('artifacts/:turnId/:filename')
  @BypassTransform()
  @ApiOperation({
    summary: 'Tải trực tiếp tệp kết quả (error_rows.csv, transformed_matrix.json...) của turn',
  })
  async downloadTurnArtifact(
    @Param('turnId') turnId: string,
    @Param('filename') filename: string,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<StreamableFile> {
    if (!this.tmpManager?.readRawFile) {
      throw new ServiceUnavailableException('Kho artifact tạm chưa sẵn sàng.');
    }
    const contentType = resolveDownloadableArtifactContentType(filename);
    if (!contentType) {
      throw new BadRequestException(
        'Tên tệp artifact không hợp lệ hoặc không được phép tải.',
      );
    }
    let buffer: Buffer;
    try {
      buffer = await this.tmpManager.readRawFile(turnId, filename);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (msg.includes('turnId không hợp lệ')) {
        throw new BadRequestException(msg);
      }
      throw new NotFoundException(
        `Không tìm thấy tệp "${filename}" trong turn "${turnId}".`,
      );
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(buffer);
  }
}
