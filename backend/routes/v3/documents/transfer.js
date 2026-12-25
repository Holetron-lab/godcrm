import express from 'express';
import { z } from 'zod';
import { apiLogger, success, error, badRequest } from './_helpers.js';
import { DocumentTransferError, listDocumentTransferTargets, transferDocument } from '../../../services/documents/transfer.js';

const router = express.Router();
const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number);

function transferFailure(res, err) {
  if (err instanceof z.ZodError) return badRequest(res, 'Invalid document transfer parameters');
  if (err instanceof DocumentTransferError) return error(res, 'DOCUMENT_TRANSFER_ERROR', err.message, err.status);
  apiLogger.error({ err }, 'Document transfer failed');
  return error(res, 'DOCUMENT_TRANSFER_ERROR', 'Document transfer failed', 500);
}

router.get('/documents/transfer-targets', async (req, res) => {
  try {
    const widget_id = pathId.parse(req.query.widget_id);
    return success(res, await listDocumentTransferTargets({ widget_id }, req.user.id));
  } catch (err) {
    return transferFailure(res, err);
  }
});

router.post('/documents/:documentId/transfer', async (req, res) => {
  try {
    const document_id = pathId.parse(req.params.documentId);
    return success(res, await transferDocument({ ...req.body?.data, document_id }, req.user.id));
  } catch (err) {
    return transferFailure(res, err);
  }
});

export default router;
