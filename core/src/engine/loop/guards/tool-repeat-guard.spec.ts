import {
  MAX_STATEFUL_CONSECUTIVE_REPEATS,
  ToolRepeatGuard,
} from './tool-repeat-guard';

describe('ToolRepeatGuard', () => {
  it('recordAttempt() counts up from 1 for each call with the same signature', () => {
    const guard = new ToolRepeatGuard();

    expect(guard.recordAttempt('sig-a')).toBe(1);
    expect(guard.recordAttempt('sig-a')).toBe(2);
    expect(guard.recordAttempt('sig-a')).toBe(3);
  });

  it('tracks each signature independently', () => {
    const guard = new ToolRepeatGuard();

    guard.recordAttempt('sig-a');
    guard.recordAttempt('sig-a');
    guard.recordAttempt('sig-b');

    expect(guard.recordAttempt('sig-a')).toBe(3);
    expect(guard.recordAttempt('sig-b')).toBe(2);
  });

  it('getCachedSuccess() returns undefined before anything is cached', () => {
    const guard = new ToolRepeatGuard();

    expect(guard.getCachedSuccess('sig-a')).toBeUndefined();
  });

  it('cacheSuccess()/getCachedSuccess() round-trip for the same signature', () => {
    const guard = new ToolRepeatGuard();

    guard.cacheSuccess('sig-a', 'preview text', 'feed text');

    expect(guard.getCachedSuccess('sig-a')).toEqual({
      resultPreview: 'preview text',
      feedText: 'feed text',
    });
  });

  it('does not leak a cached success across different signatures', () => {
    const guard = new ToolRepeatGuard();

    guard.cacheSuccess('sig-a', 'preview a', 'feed a');

    expect(guard.getCachedSuccess('sig-b')).toBeUndefined();
  });

  it('evaluateAttempt() tracks consecutive streak with cacheable=false when stateful=true and resets on other calls', () => {
    const guard = new ToolRepeatGuard();

    expect(guard.evaluateAttempt('snap:{}', 1, true)).toEqual({
      attempts: 1,
      limit: MAX_STATEFUL_CONSECUTIVE_REPEATS,
      cacheable: false,
    });
    expect(guard.evaluateAttempt('snap:{}', 1, true)).toEqual({
      attempts: 2,
      limit: MAX_STATEFUL_CONSECUTIVE_REPEATS,
      cacheable: false,
    });

    // Intervening click resets the consecutive streak for snap:{}
    expect(guard.evaluateAttempt('click:{"target":"[e3]"}', 1, true).attempts).toBe(1);
    expect(guard.evaluateAttempt('snap:{}', 1, true).attempts).toBe(1);

    // Consecutive non-interleaved calls still trip MAX_STATEFUL_CONSECUTIVE_REPEATS
    expect(guard.evaluateAttempt('snap:{}', 1, true).attempts).toBe(2);
    expect(guard.evaluateAttempt('snap:{}', 1, true).attempts).toBe(3);
    expect(guard.evaluateAttempt('snap:{}', 1, true).attempts).toBe(4);
  });

  it('evaluateAttempt() keeps total attempts + cacheable=true for standard non-stateful tools', () => {
    const guard = new ToolRepeatGuard();

    expect(guard.evaluateAttempt('read:{}', 1, false)).toEqual({
      attempts: 1,
      limit: 1,
      cacheable: true,
    });
    expect(guard.evaluateAttempt('other:{}', 1, false).attempts).toBe(1);
    expect(guard.evaluateAttempt('read:{}', 1, false)).toEqual({
      attempts: 2,
      limit: 1,
      cacheable: true,
    });

    guard.cacheSuccess('snap:{}', 'p', 'f', false);
    expect(guard.getCachedSuccess('snap:{}')).toBeUndefined();
  });
});
