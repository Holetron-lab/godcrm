import express from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { changeForgejoClient, changeOfficeClient } from '../../services/oidc/forgejoProvisioning.js';
import { apiLogger } from '../../utils/logger.js';

const router = express.Router();
// Match createAccessToken in authShared.js. Other signed JWTs can also carry a user id.
const officeSession = z.strictObject({
  id: z.number().int().positive(), email: z.string(), role: z.string(), iat: z.number(), exp: z.number(),
});
const bodySchema = z.object({ data: z.object({ action: z.enum(['provision', 'disable', 'enable']) }).strict() }).strict();
const conflicts = new Set(['WRONG_MASTER', 'WRONG_DATABASE', 'SCHEMA_MISMATCH', 'SCHEMA_REQUIRED_COLUMN',
  'CLIENT_CONFLICT', 'CLIENT_DISABLED_CONFLICT', 'SECRET_VAULT_UNAVAILABLE', 'SECRET_READBACK_FAILED', 'SECRET_UNAVAILABLE',
  'BACKUP_PERMISSIONS', 'BACKUP_MISMATCH']);

const handle = (changeClient) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.authMethod !== 'jwt') return res.status(401).json({ error: 'OWNER_SESSION_REQUIRED' });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'INVALID_INPUT' });
  try {
    const result = await changeClient({ action: parsed.data.data.action, actor: req.user.id });
    return res.json({ success: true, data: result });
  } catch (err) {
    const code = err.message;
    if (code === 'OWNER_REQUIRED') return res.status(403).json({ error: code });
    if (code === 'CLIENT_NOT_FOUND') return res.status(404).json({ error: code });
    if (conflicts.has(code)) return res.status(409).json({ error: code });
    // DB errors can embed SQL parameters (including vault ciphertext). Do not log err.
    apiLogger.error({ route: req.route.path, action: parsed.data.data.action, actor: req.user.id }, 'OIDC provisioning failed');
    return res.status(500).json({ error: 'PROVISIONING_FAILED' });
  }
};

router.post('/admin/forgejo', authenticate, handle(changeForgejoClient));
// The parent router also serves discovery under /.well-known.
router.post('/admin/workadventure-office', authenticate, (req, res, next) => {
  if (req.baseUrl !== '/oauth') return res.sendStatus(404);
  if (!officeSession.safeParse(req.user).success) return res.status(401).json({ error: 'OWNER_SESSION_REQUIRED' });
  next();
}, handle(changeOfficeClient));

export default router;
