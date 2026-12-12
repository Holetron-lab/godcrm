// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./bot.js', import.meta.url), 'utf8');

function fixture(env = {}, execute = async () => ({ stdout: 'ok', stderr: '' })) {
  const handlers = [], commands = [], messages = [];
  class Telegram {
    onText(regex, handler) { handlers.push([regex, handler]); }
    on() {}
    async sendMessage(_chat, text) { messages.push(text); return { message_id: 7 }; }
    async editMessageText(text) { messages.push(text); }
  }
  const context = vm.createContext({
    require: name => name === 'dotenv' ? { config() {} }
      : name === 'node-telegram-bot-api' ? Telegram
      : name === 'child_process' ? { exec() {} }
      : name === 'util' ? { promisify: () => async (command, options) => {
        commands.push({ command, options });
        return execute(command, options);
      } } : require(name),
    process: { env: { BOT_TOKEN: 'fixture', OWNER_ID: '1', ...env } },
    console: { log() {}, error() {} }, Buffer, setInterval: () => 0,
  });
  vm.runInContext(source, context);
  return {
    commands, messages,
    trigger(command, id = 1, actor = 1) {
      const found = handlers.find(([regex]) => String(regex).includes('connector_ro') && regex.test(command));
      if (!found) throw new Error(`no handler for ${command}`);
      const [regex, handler] = found;
      handler({ text: command, from: { id: actor }, chat: { id: 1 }, message_id: id }, regex.exec(command));
    },
    async settled() {
      await vi.waitFor(() => expect(vm.runInContext('activeLocks.size', context)).toBe(0));
    },
  };
}

test.each([
  ['status', 60000],
  ['start', 180000],
  ['stop', 180000],
])('/connector_ro_%s runs only the fixed action on DEV_HOST', async (action, timeout) => {
  const f = fixture({ DEV_HOST: 'dev72', PROD_HOST: 'forbidden-prod' });
  f.trigger(`/connector_ro_${action}`);
  await f.settled();
  expect(f.commands).toEqual([{
    command: `ssh -o BatchMode=yes -o ConnectTimeout=10 dev72 'bash /root/production/business-crm/scripts/dev-connector-ro.sh ${action}'`,
    options: { timeout },
  }]);
  expect(f.messages.at(-1)).toContain(`${action} completed`);
  expect(f.messages.at(-1)).toContain('Public DEV remains godcrm:5000');
  expect(f.messages.at(-1)).not.toContain('forbidden-prod');
});

test('accepts bot addressing but rejects arguments and command injection', async () => {
  const f = fixture();
  let id = 1;
  for (const input of ['/connector_ro_start', '/connector_ro_start@GodcrmBot', '/connector_ro_status  ']) {
    expect(() => f.trigger(input, id++)).not.toThrow();
    await f.settled();
  }
  for (const input of ['/connector_ro_start now', '/connector_ro_start;id', '/connector_ro_delete',
    'text /connector_ro_start', '/connector_ro_start\n/status']) {
    expect(() => f.trigger(input)).toThrow('no handler');
  }
});

test('denies unauthorized users without executing shell', async () => {
  const f = fixture();
  f.trigger('/connector_ro_start', 1, 2);
  await f.settled();
  expect(f.commands).toEqual([]);
  expect(f.messages.at(-1)).toContain('Access denied');
});

test('failure is reported without success and the shared lock is released', async () => {
  let fail = true;
  const f = fixture({}, async () => {
    if (fail) throw Object.assign(new Error('readonly role missing'), { code: 1, stderr: 'readonly role missing' });
    return { stdout: 'ok', stderr: '' };
  });
  f.trigger('/connector_ro_start');
  await f.settled();
  expect(f.messages.at(-1)).toContain('failed: readonly role missing');
  expect(f.messages.some(text => text.includes('start completed'))).toBe(false);
  fail = false;
  f.trigger('/connector_ro_stop', 2);
  await f.settled();
  expect(f.commands).toHaveLength(2);
  expect(f.messages.at(-1)).toContain('stop completed');
});

test('start and stop cannot run concurrently', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture({}, () => pending);
  f.trigger('/connector_ro_start');
  await vi.waitFor(() => expect(f.commands).toHaveLength(1));
  f.trigger('/connector_ro_stop', 2);
  expect(f.commands).toHaveLength(1);
  expect(f.messages.at(-1)).toContain('skipping');
  resolve({ stdout: 'ok', stderr: '' });
  await f.settled();
});
