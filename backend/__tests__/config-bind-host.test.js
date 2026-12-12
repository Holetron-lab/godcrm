import { afterEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test('server bind defaults to all interfaces for existing runtimes', async () => {
  vi.stubEnv('BIND_HOST', '');
  const { config } = await import('../config.js');
  expect(config.BIND_HOST).toBe('0.0.0.0');
});

test('server bind accepts an explicit loopback host', async () => {
  vi.stubEnv('BIND_HOST', '127.0.0.1');
  const { config } = await import('../config.js');
  expect(config.BIND_HOST).toBe('127.0.0.1');
});

test('initial listen and EADDRINUSE retry use the same configured bind host', () => {
  const source = readFileSync('backend/server.js', 'utf8');
  expect(source).toContain('httpServer.listen(PORT, config.BIND_HOST)');
  expect(source).toContain('httpServer.listen(PORT, config.BIND_HOST, () => {');
  expect(source).not.toContain('httpServer.listen(PORT)');
});
