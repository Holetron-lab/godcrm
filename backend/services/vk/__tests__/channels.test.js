// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { hashToken } from '../../tokens/tokenHash.js';
import {
  createVkChannel,
  resolveVkCallbackChannel,
  revokeVkChannel,
  setupVkChannel,
  verifyVkCallbackSecret,
} from '../channels.js';

const credentials = {
  access_token: 'fixture-token', group_id: '12345', transport: 'callback', callback_secret: 'secret',
};

describe('VK channel credentials and setup', () => {
  it('stores only prefix/hash for intake and Callback secrets', async () => {
    const run = vi.fn().mockResolvedValue({ lastInsertRowid: 7 });
    const result = await createVkChannel({ connectorId: 7, spaceId: 11, fields: credentials }, run);
    expect(result.publicId).toMatch(/^[a-f0-9]{32}$/);
    expect(result.intakeToken).toMatch(/^vki_[a-f0-9]{64}$/);
    const params = run.mock.calls[0][1];
    expect(params).not.toContain(result.intakeToken);
    expect(params).not.toContain('secret');
    expect(params).toContain(hashToken(result.intakeToken).hash);
    expect(params).toContain(hashToken('secret').hash);
  });

  it('resolves only a live exact intake token and verifies the Callback secret', async () => {
    const token = 'vki_fixture-token';
    const channel = {
      connector_id: 7, callback_token_hash: hashToken(token).hash,
      callback_secret_hash: hashToken('secret').hash,
    };
    const get = vi.fn().mockResolvedValue(channel);
    expect(await resolveVkCallbackChannel('a'.repeat(32), token, get)).toEqual(channel);
    expect(await resolveVkCallbackChannel('a'.repeat(32), 'vki_wrong-token', get)).toBeNull();
    expect(verifyVkCallbackSecret(channel, 'secret')).toBe(true);
    expect(verifyVkCallbackSecret(channel, 'wrong')).toBe(false);
  });

  it('creates only our Callback server and enables message events with pinned API version', async () => {
    const run = vi.fn().mockResolvedValue({ lastInsertRowid: 7 });
    const call = vi.fn()
      .mockResolvedValueOnce({ server_id: 88 })
      .mockResolvedValueOnce(1);
    const result = await setupVkChannel({ connectorId: 7, spaceId: 11, callbackBaseUrl: 'https://crm.test/callback', provision: true }, {
      getCredentials: async () => credentials,
      getChannel: async () => null,
      create: (args) => createVkChannel(args, run),
      call,
      run,
    });
    expect(result.serverId).toBe(88);
    expect(result.callbackUrl).toBe(`https://crm.test/callback/${result.publicId}/${result.intakeToken}`);
    expect(call.mock.calls[0][0]).toBe('groups.addCallbackServer');
    expect(call.mock.calls[0][2]).toMatchObject({ url: result.callbackUrl, group_id: 12345, secret_key: 'secret' });
    expect(call.mock.calls[1][0]).toBe('groups.setCallbackSettings');
    expect(call.mock.calls[1][2]).toMatchObject({ server_id: 88, api_version: '5.199', message_new: 1, message_event: 1 });
  });

  it('edits only the existing CRM-owned server when setup is repeated', async () => {
    const call = vi.fn().mockResolvedValue(1);
    const result = await setupVkChannel({ connectorId: 7, spaceId: 11, callbackBaseUrl: 'https://crm.test/callback', provision: true }, {
      getCredentials: async () => credentials,
      getChannel: async () => ({ callback_server_id: 88 }),
      create: async () => ({ publicId: 'public', intakeToken: 'intake' }),
      call,
      run: vi.fn(),
    });
    expect(result.serverId).toBe(88);
    expect(call.mock.calls[0][0]).toBe('groups.editCallbackServer');
    expect(call.mock.calls[0][2]).toMatchObject({ server_id: 88, url: result.callbackUrl });
    expect(call.mock.calls.some(item => item[0] === 'groups.addCallbackServer')).toBe(false);
  });

  it('deletes only the stored CRM-owned server on revoke', async () => {
    const call = vi.fn().mockResolvedValue(1);
    const run = vi.fn();
    await revokeVkChannel(7, {
      getChannel: async () => ({ connector_id: 7, group_id: 12345, callback_server_id: 88 }),
      getCredentials: async () => credentials,
      call,
      run,
    });
    expect(call).toHaveBeenCalledWith('groups.deleteCallbackServer', credentials, { group_id: 12345, server_id: 88 });
    expect(run).toHaveBeenCalledWith(expect.stringContaining("health = 'revoked'"), [7]);
  });
});
