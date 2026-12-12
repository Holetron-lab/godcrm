// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbAll = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbAll: (...args) => dbAll(...args),
  dbGet: vi.fn(),
  isPostgres: () => true,
}));

vi.mock('../../../utils/logger.js', () => {
  const mkLogger = () => ({
    error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn(),
    child: () => mkLogger(),
  });
  return { aiLogger: mkLogger(), apiLogger: mkLogger(), dbLogger: mkLogger(), default: mkLogger() };
});

const { loadDocumentAtoms } = await import('../renderMarkdown.js');

beforeEach(() => {
  dbAll.mockReset();
});

describe('document atom language rendering', () => {
  it('renders content_ru written by explicit or auto-detected Russian creation', async () => {
    dbAll.mockResolvedValue([
      { id: 1, data: { level: 'h1', content_ru: 'Русский заголовок', order: 10 } },
      { id: 2, data: { level: 'text', content_ru: 'Русский текст', order: 20 } },
    ]);

    const atoms = await loadDocumentAtoms(456);

    expect(atoms.map((atom) => atom.content)).toEqual(['Русский заголовок', 'Русский текст']);
  });

  it('keeps English precedence and legacy content fallback', async () => {
    dbAll.mockResolvedValue([
      { id: 1, data: { level: 'text', content_en: 'English', content_ru: 'Русский', order: 10 } },
      { id: 2, data: { level: 'text', content: 'Legacy', order: 20 } },
    ]);

    const atoms = await loadDocumentAtoms(456);

    expect(atoms.map((atom) => atom.content)).toEqual(['English', 'Legacy']);
  });
});
