// @vitest-environment node
// `run_timeout_min` is the CLI inactivity limit, defaulting to one hour.
import { describe, it, expect } from 'vitest';
import { resolveRunTimeoutMin, resolveRunTimeoutMs } from '../run-timeout.js';

describe('resolveRunTimeoutMin', () => {
  it('uses the agent row value when set', () => {
    expect(resolveRunTimeoutMin({ run_timeout_min: 45 }, 'command')).toBe(45);
    expect(resolveRunTimeoutMin({ run_timeout_min: '7' }, null)).toBe(7);
  });

  it('defaults to 60 min for every invocation type', () => {
    expect(resolveRunTimeoutMin({}, 'command')).toBe(60);
    expect(resolveRunTimeoutMin({}, 'mention')).toBe(60);
    expect(resolveRunTimeoutMin({}, null)).toBe(60);
    expect(resolveRunTimeoutMin(undefined, undefined)).toBe(60);
  });

  it('ignores empty, zero, negative and junk values', () => {
    for (const bad of ['', null, 0, -5, 'abc', NaN]) {
      expect(resolveRunTimeoutMin({ run_timeout_min: bad }, 'command')).toBe(60);
    }
  });

  it('resolveRunTimeoutMs is minutes × 60 000', () => {
    expect(resolveRunTimeoutMs({ run_timeout_min: 2 }, null)).toBe(120_000);
    expect(resolveRunTimeoutMs({}, 'command')).toBe(3_600_000);
  });
});
