// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pollVkChannelOnce } from '../longPoll.js';

const channel = { connector_id: 7, group_id: 12345, longpoll_ts: '101', lease_owner: 'worker-a' };
const credentials = { access_token: 'fixture', api_version: '5.199' };
const server = { server: 'https://lp.vk.test/wh12345', key: 'session-key', ts: '100' };
let store;
let run;

beforeEach(() => {
  store = vi.fn();
  run = vi.fn();
});

function dependencies(body) {
  return {
    getCredentials: async () => credentials,
    getServer: async () => server,
    get: vi.fn().mockResolvedValue({ data: body }),
    store,
    run,
  };
}

describe('VK Long Poll worker', () => {
  it('uses server/key/ts and wait=25 without persisting the session key', async () => {
    const deps = dependencies({ ts: '102', updates: [{ event_id: 'event-1', type: 'message_new', object: {} }] });
    expect(await pollVkChannelOnce(channel, deps)).toMatchObject({ action: 'ingest', ts: '102' });
    expect(deps.get).toHaveBeenCalledWith(server.server, expect.objectContaining({
      params: { act: 'a_check', key: 'session-key', ts: '101', wait: 25 },
      timeout: 35_000,
    }));
    expect(store).toHaveBeenCalledWith(7, '102', expect.any(Array), undefined);
    expect(run).not.toHaveBeenCalled();
  });

  it('records a possible gap on failed:1 and continues from the supplied ts', async () => {
    const deps = dependencies({ failed: 1, ts: '103' });
    expect(await pollVkChannelOnce(channel, deps)).toMatchObject({ action: 'resume', gap: true });
    expect(run).toHaveBeenCalledWith(expect.stringContaining('gap_detected_at = now()'), ['103', 7]);
    expect(store).not.toHaveBeenCalled();
  });

  it.each([2, 3])('resets the session on failed:%s without advancing ts', async failed => {
    const deps = dependencies({ failed });
    expect(await pollVkChannelOnce(channel, deps)).toMatchObject({ action: 'reset' });
    expect(store).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
