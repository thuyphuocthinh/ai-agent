import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  REACT_USER_INPUT_ELICITATION_GUIDANCE,
  USER_INPUT_ELICITATION_INVALID_ARGS_MSG,
  USER_INPUT_ELICITATION_PARAMETERS_SCHEMA,
  USER_INPUT_ELICITATION_TOOL_NAME,
} from '@agent/core/constants';
import { CallToolResponseDto, McpToolDto } from '../../../contracts/dtos/mcp.dto';
import { INativeTool } from './native-tool.interface';
import { NativeToolRegistryService } from './native-tool-registry.service';
import { nativeToolError } from './native-tool-response.util';

/**
 * Tool nội bộ cho phép LLM trong ReAct loop yêu cầu bật Form Elicitation
 * khi thiếu 1–3 tham số người dùng không thể tra cứu bằng tool đọc.
 */
@Injectable()
export class RequestUserInputTool implements INativeTool, OnModuleInit {
  readonly name = USER_INPUT_ELICITATION_TOOL_NAME;
  readonly description = REACT_USER_INPUT_ELICITATION_GUIDANCE;
  readonly inputSchema: Record<string, unknown> = USER_INPUT_ELICITATION_PARAMETERS_SCHEMA;

  constructor(private readonly registry: NativeToolRegistryService) {}

  onModuleInit(): void {
    this.registry.registerTool(this);
  }

  toMcpToolDto(): McpToolDto {
    return {
      name: this.name,
      description: this.description,
      inputSchema: this.inputSchema,
      annotations: { readOnlyHint: true },
      authType: 'SYSTEM',
    };
  }

  async execute(_args: Record<string, unknown>): Promise<CallToolResponseDto> {
    return nativeToolError('INVALID_ARGUMENTS', USER_INPUT_ELICITATION_INVALID_ARGS_MSG);
  }
}
