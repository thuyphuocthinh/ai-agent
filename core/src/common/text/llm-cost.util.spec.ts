const mockGetCurrentRunTree = jest.fn();

jest.mock('langsmith/traceable', () => ({
  getCurrentRunTree: (...args: unknown[]) => mockGetCurrentRunTree(...args),
}));

import {
  attachEmbeddingCostMetadata,
  attachLlmCostMetadata,
  estimateCostUsd,
  estimateEmbeddingCostUsd,
} from './llm-cost.util';

describe('estimateCostUsd (Giai đoạn 4, Step 7)', () => {
  it('computes cost from input/output tokens using the registry price for a known model', () => {
    const cost = estimateCostUsd('gpt-4o-mini', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });

    // gpt-4o-mini: $0.15/1M in + $0.6/1M out
    expect(cost).toBeCloseTo(0.15 + 0.6, 5);
  });

  it('scales proportionally for token counts smaller than 1 million', () => {
    const cost = estimateCostUsd('gpt-4o-mini', {
      inputTokens: 500_000,
      outputTokens: 0,
    });

    expect(cost).toBeCloseTo(0.075, 5);
  });

  it('returns null for a model id not in the registry', () => {
    const cost = estimateCostUsd('unknown-model', {
      inputTokens: 100,
      outputTokens: 100,
    });

    expect(cost).toBeNull();
  });

  it('computes Anthropic cacheCreation (1.25x) and cacheRead (0.1x) token costs for claude-sonnet-4-5', () => {
    const cost = estimateCostUsd('claude-sonnet-4-5', {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheCreationTokens: 200_000,
      cacheReadTokens: 1_000_000,
    });

    // input: 0.1 * 3 = 0.3; output: 0.01 * 15 = 0.15; cacheWrite: 0.2 * 3 * 1.25 = 0.75; cacheRead: 1 * 3 * 0.1 = 0.3
    expect(cost).toBeCloseTo(1.5, 5);
  });

  it('applies strategy cache hit discount to cachedTokens for DeepSeek (0.1x) and Gemini (0.25x)', () => {
    const deepseekCost = estimateCostUsd('deepseek-chat', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedTokens: 800_000,
    });
    // deepseek: $0.14/1M -> uncached 0.2M * 0.14 = 0.028; cached 0.8M * 0.14 * 0.1 = 0.0112 -> 0.0392
    expect(deepseekCost).toBeCloseTo(0.0392, 5);

    const geminiCost = estimateCostUsd('gemini-2.5-flash', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedTokens: 800_000,
    });
    // gemini-2.5-flash: $0.30/1M -> uncached 0.2M * 0.3 = 0.06; cached 0.8M * 0.3 * 0.25 = 0.06 -> 0.12
    expect(geminiCost).toBeCloseTo(0.12, 5);
  });
});

describe('attachLlmCostMetadata (Giai đoạn 4, Step 7)', () => {
  afterEach(() => jest.clearAllMocks());

  it('sets usage_metadata (LangSmith-recognized snake_case shape) on the current run tree when tracing is active', () => {
    const runTree: {
      metadata?: {
        usage_metadata: {
          input_tokens: number;
          output_tokens: number;
          total_tokens: number;
          total_cost?: number;
        };
      };
    } = {};
    mockGetCurrentRunTree.mockReturnValue(runTree);

    attachLlmCostMetadata('gpt-4o-mini', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });

    expect(mockGetCurrentRunTree).toHaveBeenCalledWith(true);
    expect(runTree.metadata?.usage_metadata.input_tokens).toBe(1_000_000);
    expect(runTree.metadata?.usage_metadata.output_tokens).toBe(1_000_000);
    expect(runTree.metadata?.usage_metadata.total_tokens).toBe(2_000_000);
    expect(runTree.metadata?.usage_metadata.total_cost).toBeCloseTo(0.75, 5);
  });

  it('does nothing (no throw) when tracing is disabled — getCurrentRunTree(true) returns undefined', () => {
    mockGetCurrentRunTree.mockReturnValue(undefined);

    expect(() =>
      attachLlmCostMetadata('gpt-4o-mini', {
        inputTokens: 100,
        outputTokens: 100,
      }),
    ).not.toThrow();
  });

  it('includes cached_tokens (ver3.md — prompt caching) when provided', () => {
    const runTree: {
      metadata?: { usage_metadata: { cached_tokens?: number } };
    } = {};
    mockGetCurrentRunTree.mockReturnValue(runTree);

    attachLlmCostMetadata('gpt-4o-mini', {
      inputTokens: 1000,
      outputTokens: 100,
      cachedTokens: 800,
    });

    expect(runTree.metadata?.usage_metadata.cached_tokens).toBe(800);
  });

  it('omits cached_tokens entirely when not provided (no cache hit info from the provider)', () => {
    const runTree: { metadata?: { usage_metadata: object } } = {};
    mockGetCurrentRunTree.mockReturnValue(runTree);

    attachLlmCostMetadata('gpt-4o-mini', {
      inputTokens: 1000,
      outputTokens: 100,
    });

    expect(runTree.metadata?.usage_metadata).not.toHaveProperty(
      'cached_tokens',
    );
  });

  it('omits total_cost (instead of sending null, which LangSmith would reject) for an unregistered model — token usage itself is not lost', () => {
    const runTree: { metadata?: unknown } = {};
    mockGetCurrentRunTree.mockReturnValue(runTree);

    attachLlmCostMetadata('unknown-model', {
      inputTokens: 10,
      outputTokens: 20,
    });

    expect(runTree.metadata).toEqual({
      usage_metadata: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
    });
  });
});

describe('estimateEmbeddingCostUsd', () => {
  it('computes cost from input tokens using the registered embedding price', () => {
    const cost = estimateEmbeddingCostUsd('text-embedding-3-small', 1_000_000);

    expect(cost).toBeCloseTo(0.02, 5);
  });

  it('returns null for an unregistered embedding model', () => {
    expect(
      estimateEmbeddingCostUsd('unknown-embedding-model', 1000),
    ).toBeNull();
  });
});

describe('attachEmbeddingCostMetadata', () => {
  afterEach(() => jest.clearAllMocks());

  it('sets usage_metadata with input tokens doubling as total (no output tokens for embeddings)', () => {
    const runTree: {
      metadata?: {
        usage_metadata: {
          input_tokens: number;
          total_tokens: number;
          total_cost?: number;
        };
      };
    } = {};
    mockGetCurrentRunTree.mockReturnValue(runTree);

    attachEmbeddingCostMetadata('text-embedding-3-small', 1_000_000);

    expect(runTree.metadata?.usage_metadata.input_tokens).toBe(1_000_000);
    expect(runTree.metadata?.usage_metadata.total_tokens).toBe(1_000_000);
    expect(runTree.metadata?.usage_metadata.total_cost).toBeCloseTo(0.02, 5);
  });

  it('does nothing (no throw) when tracing is disabled', () => {
    mockGetCurrentRunTree.mockReturnValue(undefined);

    expect(() =>
      attachEmbeddingCostMetadata('text-embedding-3-small', 100),
    ).not.toThrow();
  });
});
