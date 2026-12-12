import jwt from 'jsonwebtoken';
import { apiLogger } from '../../utils/logger.js';

export function createHttpAgentTrigger({
  internalUrl,
  jwtSecret,
  fetchImpl = fetch,
  timeoutMs = 30_000,
  logger = apiLogger,
}) {
  return async function triggerAgent({ conversationId, content, senderUserId }) {
    try {
      const token = jwt.sign(
        { id: senderUserId, email: 'factory-task-reader@godcrm.local' },
        jwtSecret,
        { expiresIn: '5m' },
      );
      const response = await fetchImpl(`${internalUrl}/api/v3/chat/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          content,
          content_type: 'text',
          agent_mode: 'agent',
          attachments: [],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        logger.error({ conversationId, status: response.status }, '[FactoryTaskReaderBot] Agent trigger failed');
        return false;
      }
      return true;
    } catch (error) {
      logger.error({ conversationId, error: error.message }, '[FactoryTaskReaderBot] Agent trigger error');
      return false;
    }
  };
}
