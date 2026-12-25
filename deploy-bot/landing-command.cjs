module.exports = async function landingCommand(bot, msg, options) {
  const { owner, enabled, local, lock, unlock } = options;
  const send = text => bot.sendMessage(msg.chat.id, text);
  if (!Number.isSafeInteger(owner) || owner <= 0 || msg.from?.id !== owner ||
      msg.chat?.type !== 'private' || msg.chat.id !== owner || msg.forward_origin || msg.forward_date) {
    return send('Access denied. Private owner command only.');
  }
  const sha = /^\/deploy_landing(?:@[A-Za-z0-9_]+)? +([a-f0-9]{40})\s*$/.exec(msg.text)?.[1];
  if (!sha) return send('Usage: /deploy_landing <full SHA>');
  if (!enabled || !local) return send('Landing publishing disabled or non-local PROD_HOST.');
  if (!lock()) return send('PROD busy or duplicate message.');
  try {
    const { publishLanding } = await import('./landing-release.mjs');
    await send('Checking landing ' + sha + ' and G9. CRM deployment is excluded.');
    const result = await publishLanding(sha, options);
    return send(result);
  } catch (error) {
    // Do not echo runner output or environment details to Telegram.
    console.error('[landing]', sha, error.message);
    return send('Landing ' + sha + ' stopped. ' + (error.publicStatus || 'Check approval, G9 and release evidence.') +
      ' No automatic retry.');
  } finally {
    unlock();
  }
};
