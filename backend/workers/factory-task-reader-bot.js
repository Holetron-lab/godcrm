import '../config.js';
import http from 'node:http';
import { apiLogger } from '../utils/logger.js';
import { closeDatabase, getAdapter } from '../database/connection.js';
import secretsVault from '../services/secrets/SecretsVault.js';
import { loadFactoryTaskReaderConfig } from '../services/factoryTaskReaderBot/config.js';
import { createTelegramClient } from '../services/factoryTaskReaderBot/telegram.js';
import { createFactoryTaskReaderStore } from '../services/factoryTaskReaderBot/store.js';
import { createFactoryTaskReaderService } from '../services/factoryTaskReaderBot/service.js';
import { createHttpAgentTrigger } from '../services/factoryTaskReaderBot/trigger.js';
import { pollOnce } from '../services/factoryTaskReaderBot/polling.js';

const logger = apiLogger.child({ module: 'factory-task-reader-bot' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendFailureAlert(config, error) {
  if (!config.alertWebhookUrl) return;
  try {
    await fetch(config.alertWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service: 'factory-task-reader-bot',
        severity: 'critical',
        message: 'Telegram polling failed repeatedly',
        error: error.message.slice(0, 200),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (alertError) {
    logger.error({ error: alertError.message }, '[FactoryTaskReaderBot] Failure alert delivery failed');
  }
}

async function main() {
  const config = loadFactoryTaskReaderConfig();
  const adapter = await getAdapter();
  await secretsVault.init({ adapter });
  const token = await secretsVault.getSecret(config.secretKey, { spaceId: config.secretSpaceId });
  if (!token) throw new Error('Factory Task Reader bot token is not configured');

  const store = createFactoryTaskReaderStore();
  const [sender, agent] = await Promise.all([
    store.resolveSender(config.senderUserId),
    store.resolveAgent(config.agentRowId),
  ]);
  const telegram = createTelegramClient({ token });
  const bot = await telegram.getMe();
  if (`@${bot.username}` !== config.botUsername) {
    throw new Error('Factory Task Reader bot username does not match the configured token');
  }

  const service = createFactoryTaskReaderService({
    config: { ...config, agentUserId: agent.user_id },
    store,
    telegram,
    triggerAgent: createHttpAgentTrigger({
      internalUrl: config.internalUrl,
      jwtSecret: config.jwtSecret,
    }),
    logger,
  });

  const controller = new AbortController();
  let stopping = false;
  let consecutiveFailures = 0;
  let lastPollSuccess = Date.now();
  let lastPollError = null;

  const healthServer = http.createServer((req, res) => {
    if (req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    const healthy = !stopping && consecutiveFailures < 3 && Date.now() - lastPollSuccess < 90_000;
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: healthy,
      service: 'factory-task-reader-bot',
      consecutiveFailures,
      lastPollSuccessAt: new Date(lastPollSuccess).toISOString(),
      lastPollErrorAt: lastPollError ? new Date(lastPollError).toISOString() : null,
    }));
  });
  await new Promise((resolve, reject) => {
    healthServer.once('error', reject);
    healthServer.listen(config.healthPort, '127.0.0.1', resolve);
  });

  await telegram.deleteWebhook();
  logger.info({ botUsername: config.botUsername, senderUserId: sender.id, agentUserId: agent.user_id }, '[FactoryTaskReaderBot] Worker ready');
  process.send?.('ready');

  const stop = () => {
    stopping = true;
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  while (!stopping) {
    try {
      await pollOnce({ telegram, store, service, signal: controller.signal });
      consecutiveFailures = 0;
      lastPollSuccess = Date.now();
    } catch (error) {
      if (stopping) break;
      consecutiveFailures += 1;
      lastPollError = Date.now();
      logger.error({ error: error.message, consecutiveFailures }, '[FactoryTaskReaderBot] Polling failed');
      if (consecutiveFailures === 3) await sendFailureAlert(config, error);
      await sleep(Math.min(30_000, 1000 * (2 ** consecutiveFailures)));
    }
  }

  await new Promise((resolve) => healthServer.close(resolve));
  await secretsVault.shutdown();
  closeDatabase();
  logger.info('[FactoryTaskReaderBot] Worker stopped');
}

main().catch(async (error) => {
  logger.error({ error: error.message }, '[FactoryTaskReaderBot] Worker startup failed');
  await secretsVault.shutdown().catch(() => {});
  closeDatabase();
  process.exitCode = 1;
});
