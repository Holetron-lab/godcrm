import { apiLogger } from '../../utils/logger.js';
import { processPendingVkEvents } from './events.js';
import { startVkLongPollWorker, stopVkLongPollWorker } from './longPoll.js';
import { deliverPendingVkMessages } from './messages.js';

const log = apiLogger.child({ module: 'vk_worker' });
let timer = null;

async function tick() {
  await processPendingVkEvents();
  await deliverPendingVkMessages();
}

export function startVkCommunityWorker() {
  if (timer) return;
  startVkLongPollWorker();
  timer = setInterval(() => { tick().catch(error => log.warn({ error: error?.message }, 'VK worker tick failed')); }, 2000);
  timer.unref();
  void tick().catch(error => log.warn({ error: error?.message }, 'VK worker initial tick failed'));
}

export async function stopVkCommunityWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  await stopVkLongPollWorker();
}
