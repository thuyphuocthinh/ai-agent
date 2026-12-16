import { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import { ToolContext } from '../../../contracts/tools/tool-provider.interface';
import { MockProvider, errorResult, textResult } from './mock-provider';
import { DockerPythonSandboxRunner } from './docker-python-sandbox.runner';
import { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';

export const MOCK_COMPUTE_PROVIDER_ID = 'compute';

const TOOLS: McpToolDto[] = [
  {
    name: 'run_python',
    authType: 'SYSTEM',
    description:
      'Thực thi mã Python trong môi trường Sandbox cô lập. BẮT BUỘC: Để xuất ma trận kết quả chuyển đổi cho các tool khác sử dụng, script PHẢI ghi file ra đĩa bằng lệnh: with open(f"/tmp/artifacts/{turnId}/transformed_matrix.json", "w", encoding="utf-8") as f: json.dump(matrix, f) hoặc in ra STDOUT bằng print(f"TRANSFORMED_{len(matrix)}_ROWS"). Tuyệt đối không chỉ viết tên biến ở dòng cuối.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Mã nguồn Python cần chạy trong sandbox' },
        description: { type: 'string', description: 'Mô tả mục đích tính toán' },
        turnId: { type: 'string', description: 'ID của turn hội thoại để định vị file tạm' },
      },
      required: ['code'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'run_bash',
    authType: 'SYSTEM',
    description: 'Thực thi lệnh shell/bash trong môi trường sandbox cô lập.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Lệnh bash cần chạy' },
      },
      required: ['command'],
    },
    annotations: { readOnlyHint: true },
  },
];

function resolveComputeTurnId(
  args: Record<string, unknown>,
  context?: ToolContext,
): string {
  if (typeof args.turnId === 'string' && args.turnId.trim()) {
    return args.turnId.trim();
  }
  if (typeof args.turn_id === 'string' && args.turn_id.trim()) {
    return args.turn_id.trim();
  }
  if (context && context.messageId) {
    return context.messageId;
  }
  if (context && context.workspaceId) {
    return context.workspaceId;
  }
  return 'turn-default';
}

export function createMockComputeProvider(
  runnerOrTmpManager?: DockerPythonSandboxRunner | IArtifactTmpManager,
): MockProvider {
  let runner: DockerPythonSandboxRunner | undefined;
  if (runnerOrTmpManager && 'runPython' in runnerOrTmpManager) {
    runner = runnerOrTmpManager as DockerPythonSandboxRunner;
  } else if (runnerOrTmpManager) {
    runner = new DockerPythonSandboxRunner(
      runnerOrTmpManager as IArtifactTmpManager,
    );
  }

  return {
    id: MOCK_COMPUTE_PROVIDER_ID,
    tools: TOOLS,
    resources: [],
    call: async (
      name: string,
      args: Record<string, unknown>,
      context?: ToolContext,
    ) => {
      if (name === 'run_python') {
        const code = (args.code as string) ?? '';
        const turnId = resolveComputeTurnId(args, context);

        if (runner) {
          const res = await runner.runPython(code, turnId);
          if (res.success) {
            return textResult(
              JSON.stringify({
                exitCode: 0,
                stdout: res.stdout,
                stderr: res.stderr,
                timedOut: false,
              }),
            );
          }
          return errorResult(
            JSON.stringify({
              exitCode: 1,
              stdout: res.stdout,
              stderr: res.stderr || res.error || 'Execution failed',
              timedOut: false,
            }),
          );
        }

        return textResult(
          JSON.stringify({
            exitCode: 0,
            stdout:
              '[Python Sandbox 3.11 Execution Completed] Output: Python executed successfully.',
            stderr: '',
            timedOut: false,
          }),
        );
      }

      if (name === 'run_bash') {
        const command = (args.command as string) ?? '';
        return textResult(`[Bash Sandbox Output]\nCommand: ${command}\nStatus: SUCCESS\nOutput: Done.`);
      }

      return errorResult(`Tool "${name}" không tồn tại trong compute provider`);
    },
  };
}
