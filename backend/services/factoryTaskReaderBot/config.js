import { z } from 'zod';

const positiveInt = z.coerce.number().int().positive();

export function loadFactoryTaskReaderConfig(env = process.env) {
  const parsed = z.object({
    FACTORY_TASK_READER_CRM_USER_ID: positiveInt,
    FACTORY_TASK_READER_AGENT_ROW_ID: positiveInt.default(278400),
    FACTORY_TASK_READER_SECRET_SPACE_ID: positiveInt.default(7820),
    FACTORY_TASK_READER_SECRET_KEY: z.string().min(1).default('factorytaskreader_key'),
    FACTORY_TASK_READER_BOT_USERNAME: z.string().regex(/^@[A-Za-z0-9_]+$/).default('@factorytaskreader_bot'),
    FACTORY_TASK_READER_HEALTH_PORT: positiveInt.default(5117),
    FACTORY_TASK_READER_RATE_LIMIT_COUNT: positiveInt.default(10),
    FACTORY_TASK_READER_QUEUE_LIMIT: positiveInt.default(10),
    FACTORY_TASK_READER_ALERT_WEBHOOK_URL: z.string().url().optional(),
    INTERNAL_URL: z.string().url().default('http://127.0.0.1:5000'),
    JWT_SECRET: z.string().min(1),
  }).parse(env);

  return {
    agentRowId: parsed.FACTORY_TASK_READER_AGENT_ROW_ID,
    senderUserId: parsed.FACTORY_TASK_READER_CRM_USER_ID,
    secretSpaceId: parsed.FACTORY_TASK_READER_SECRET_SPACE_ID,
    secretKey: parsed.FACTORY_TASK_READER_SECRET_KEY,
    botUsername: parsed.FACTORY_TASK_READER_BOT_USERNAME,
    healthPort: parsed.FACTORY_TASK_READER_HEALTH_PORT,
    rateLimitCount: parsed.FACTORY_TASK_READER_RATE_LIMIT_COUNT,
    rateLimitWindowMs: 60_000,
    queueLimit: parsed.FACTORY_TASK_READER_QUEUE_LIMIT,
    alertWebhookUrl: parsed.FACTORY_TASK_READER_ALERT_WEBHOOK_URL,
    internalUrl: parsed.INTERNAL_URL.replace(/\/$/, ''),
    jwtSecret: parsed.JWT_SECRET,
  };
}
