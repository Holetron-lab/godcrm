// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseMarkdownV4 } from '../markdownParser.js';
import { atomsToMarkdown } from '../renderMarkdown.js';

describe('parseMarkdownV4', () => {
  it('preserves every H1 heading and its body in a lossless round trip', () => {
    const markdown = '# Guide\n\nIntro text.\n\n# Install\n\nRun the installer.\n\n## Next\n\nContinue here.';

    const parsed = parseMarkdownV4(markdown);

    expect(parsed.sections.map(({ level, content }) => ({ level, content }))).toEqual([
      { level: 'h1', content: 'Guide' },
      { level: 'text', content: 'Intro text.' },
      { level: 'h1', content: 'Install' },
      { level: 'text', content: 'Run the installer.' },
      { level: 'h2', content: 'Next' },
      { level: 'text', content: 'Continue here.' },
    ]);
    expect(atomsToMarkdown(parsed.sections)).toBe(markdown);
  });
});
