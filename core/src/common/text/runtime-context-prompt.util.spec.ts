import { buildRuntimeContextPrompt } from './runtime-context-prompt.util';

describe('buildRuntimeContextPrompt', () => {
  it('returns empty string when runtimeContext is absent or all fields are empty', () => {
    expect(buildRuntimeContextPrompt()).toBe('');
    expect(buildRuntimeContextPrompt({})).toBe('');
    expect(
      buildRuntimeContextPrompt({ timezone: '   ', locale: '', attributes: {} }),
    ).toBe('');
  });

  it('formats valid timezone, locale, generic attributes, and systemInstructions cleanly', () => {
    const prompt = buildRuntimeContextPrompt({
      timezone: 'Asia/Ho_Chi_Minh',
      locale: 'vi-VN',
      attributes: { currency: 'VND', channel: 'storefront-guest', maxItems: 5 },
      systemInstructions: 'Always verify stock before answering.',
    });

    expect(prompt).toContain('--- RUNTIME CONTEXT ---');
    expect(prompt).toContain('- Current local time (Asia/Ho_Chi_Minh):');
    expect(prompt).toContain('- Preferred locale: vi-VN');
    expect(prompt).toContain('- currency: VND');
    expect(prompt).toContain('- channel: storefront-guest');
    expect(prompt).toContain('- maxItems: 5');
    expect(prompt).toContain(
      '- System instructions:\nAlways verify stock before answering.',
    );
  });

  it('falls back gracefully without throwing when timezone is invalid', () => {
    const prompt = buildRuntimeContextPrompt({
      timezone: 'Invalid/Timezone_XYZ',
      locale: 'en-US',
    });

    expect(prompt).toContain('- Timezone: Invalid/Timezone_XYZ');
    expect(prompt).toContain('- Preferred locale: en-US');
  });
});
