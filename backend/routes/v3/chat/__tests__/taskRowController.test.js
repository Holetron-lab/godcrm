import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const dbAllMock = vi.fn();
const dbGetMock = vi.fn();
const dbRunMock = vi.fn();

vi.mock('../chatShared.js', () => ({
  dbAll: (...args) => dbAllMock(...args),
  dbGet: (...args) => dbGetMock(...args),
  dbRun: (...args) => dbRunMock(...args),
  isPostgres: () => true,
  safeJsonParse: value => value ? JSON.parse(value) : null,
  apiLogger: { error: vi.fn() },
  success: (res, data) => res.status(200).json({ success: true, data }),
  error: (res, code, message, status = 500) => res.status(status).json({ success: false, error: code, message }),
  notFound: (res, message) => res.status(404).json({ success: false, error: message }),
  requireAuth: (req, _res, next) => { req.user = { userId: 7 }; next(); },
}));

const { default: registerTaskRowRoutes } = await import('../taskRowController.js');

function buildApp() {
  const app = express();
  const router = express.Router();
  registerTaskRowRoutes(router);
  app.use('/chat', router);
  return app;
}

describe('row-bound chat Space inheritance', () => {
  beforeEach(() => {
    dbAllMock.mockReset();
    dbGetMock.mockReset();
    dbRunMock.mockReset();
    dbAllMock.mockResolvedValue([]);
    dbGetMock.mockImplementation(async sql => {
      if (sql.includes('FROM universal_tables')) return { space_id: 23 };
      if (sql.includes('FROM conversations WHERE id')) return { id: 44, type: 'row', space_id: 23 };
      return null;
    });
    dbRunMock.mockResolvedValue({ lastInsertRowid: 44 });
  });

  it.each([
    ['/chat/tasks/1708/90?create=true', 'task'],
    ['/chat/rows/1708/90?create=true', 'row'],
  ])('persists the bound table Space when creating %s', async (path, type) => {
    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(200);
    expect(dbGetMock).toHaveBeenCalledWith(expect.stringContaining('FROM universal_tables'), [1708]);
    const insert = dbRunMock.mock.calls.find(([sql]) => sql.includes('INSERT INTO conversations'));
    expect(insert[0]).toContain(`VALUES ('${type}', $1, $2, $3, $4, NOW(), NOW())`);
    expect(insert[0]).toContain('space_id');
    expect(insert[1]).toEqual([23, 1708, 90, 7]);
  });

  it.each([
    ['/chat/tasks/1708/90', 'task'],
    ['/chat/rows/1708/90', 'row'],
  ])('repairs a missing or stale Space when opening %s', async (path, type) => {
    for (const storedSpaceId of [null, 11]) {
      const conversation = { id: 44, type, space_id: storedSpaceId, bound_table_id: 1708, bound_row_id: 90 };
      dbAllMock.mockImplementation(async sql => sql.includes('FROM conversations c WHERE') ? [conversation] : []);
      dbRunMock.mockClear();

      const res = await request(buildApp()).get(path);

      expect(res.status).toBe(200);
      expect(res.body.data.space_id).toBe(23);
      expect(dbRunMock).toHaveBeenCalledExactlyOnceWith(
        'UPDATE conversations SET space_id = ?, updated_at = ? WHERE id = ?',
        [23, expect.any(String), 44]
      );
    }
  });
});
