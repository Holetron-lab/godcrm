import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

test('Helmet and nginx allow protected audio attachments to play from blob URLs', () => {
  const server = readFileSync('backend/server.js', 'utf8');
  const nginx = readFileSync('deploy/nginx/godcrm.conf', 'utf8');

  expect(server).toContain("'media-src': [\"'self'\", 'blob:']");
  expect(nginx).toContain("media-src 'self' blob:;");
});
