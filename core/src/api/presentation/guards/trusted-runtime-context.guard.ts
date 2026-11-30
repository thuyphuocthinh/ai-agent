import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { constantTimeEqual } from '../../../common/constant-time-equal.util';

export const INTERNAL_API_KEY_HEADER = 'x-internal-api-key';
export const AGENT_INTERNAL_API_KEY_ENV = 'AGENT_INTERNAL_API_KEY';

interface RuntimeContextRequestLike {
  headers: Record<string, string | string[] | undefined>;
  body?: {
    runtimeContext?: unknown;
    model?: unknown;
    enableCriticReflection?: unknown;
  };
}

/**
 * Guard bảo vệ các trường privileged (`runtimeContext`, `model`, `enableCriticReflection`)
 * khỏi Untrusted Browser/Client injection: nếu request gửi kèm và hệ thống bật
 * `AGENT_INTERNAL_API_KEY`, bắt buộc header `x-internal-api-key` phải khớp.
 */
@Injectable()
export class TrustedRuntimeContextGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<RuntimeContextRequestLike>();
    const hasPrivilegedOptions =
      request.body?.runtimeContext !== undefined ||
      request.body?.model !== undefined ||
      request.body?.enableCriticReflection !== undefined;
    if (!hasPrivilegedOptions) {
      return true;
    }

    const expected = process.env[AGENT_INTERNAL_API_KEY_ENV];
    if (!expected) {
      return true;
    }

    const header = request.headers[INTERNAL_API_KEY_HEADER];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!provided || !constantTimeEqual(provided, expected)) {
      throw new ForbiddenException(
        'runtimeContext chỉ chấp nhận từ caller nội bộ hợp lệ',
      );
    }
    return true;
  }
}
