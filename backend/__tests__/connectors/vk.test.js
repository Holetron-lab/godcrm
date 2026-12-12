// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { post } }));

const { getConnectorType, listConnectorTypes, validateConnectorTypeBody } = await import(
  '../../services/connectors/catalogue/index.js'
);

const fields = {
  access_token: 'vk-community-fixture-token',
  group_id: '12345',
  transport: 'callback',
  callback_secret: 'fixture-callback-secret',
};

beforeEach(() => vi.clearAllMocks());

describe('VK Community connector catalogue', () => {
  it('registers one api_key connector for one community and two transports', () => {
    const type = getConnectorType('vk');
    expect(type).toMatchObject({ slug: 'vk', auth_kind: 'api_key', refresh_supported: false });
    expect(type.fields.map(field => field.key)).toEqual([
      'access_token', 'group_id', 'transport', 'callback_secret', 'api_version',
    ]);
    expect(type.fields.find(field => field.key === 'transport').options).toEqual([
      { label: 'Callback API', value: 'callback' },
      { label: 'Bots Long Poll API', value: 'longpoll' },
    ]);
    expect(listConnectorTypes().map(item => item.slug)).toContain('vk');
  });

  it('validates the community, transport and Callback secret', () => {
    expect(validateConnectorTypeBody('vk', { fields })).toEqual({ ok: true });
    expect(validateConnectorTypeBody('vk', {
      fields: { access_token: fields.access_token, group_id: '12345', transport: 'longpoll' },
    })).toEqual({ ok: true });
    for (const invalid of [
      {},
      { ...fields, access_token: '' },
      { ...fields, group_id: '0' },
      { ...fields, transport: 'oauth' },
      { ...fields, callback_secret: '' },
      { ...fields, api_version: 'latest' },
    ]) {
      expect(validateConnectorTypeBody('vk', { fields: invalid }).ok).toBe(false);
    }
  });

  it('verifies community identity and actual token permissions', async () => {
    post
      .mockResolvedValueOnce({ data: { response: { groups: [{
        id: 12345, name: 'Fixture community', screen_name: 'fixture', photo_200: 'https://vk.com/fixture.jpg',
      }] } } })
      .mockResolvedValueOnce({ data: { response: { mask: 3, permissions: [
        { setting: 'messages', name: 'Messages' }, { setting: 'manage', name: 'Manage' },
      ] } } });

    const result = await getConnectorType('vk').test(fields);
    expect(result).toEqual({
      ok: true,
      account_label: 'Fixture community',
      scopes_granted: ['messages', 'manage'],
      identity: {
        sub: 'vk:community:12345',
        name: 'Fixture community',
        picture: 'https://vk.com/fixture.jpg',
        profile: { id: 12345, screen_name: 'fixture' },
      },
    });
    expect(post).toHaveBeenNthCalledWith(1, 'https://api.vk.com/method/groups.getById', expect.any(String), expect.objectContaining({ timeout: 10_000 }));
    expect(post).toHaveBeenNthCalledWith(2, 'https://api.vk.com/method/groups.getTokenPermissions', expect.any(String), expect.objectContaining({ timeout: 10_000 }));
    const firstBody = new URLSearchParams(post.mock.calls[0][1]);
    expect(Object.fromEntries(firstBody)).toMatchObject({ group_ids: '12345', access_token: fields.access_token, v: '5.199' });
  });

  it('requires the messages permission and redacts credentials from failures', async () => {
    post
      .mockResolvedValueOnce({ data: { response: { groups: [{ id: 12345, name: 'Fixture community' }] } } })
      .mockResolvedValueOnce({ data: { response: { mask: 0, permissions: [] } } });
    expect(await getConnectorType('vk').test(fields)).toEqual({ ok: false, error: 'vk_messages_permission_required' });

    post.mockRejectedValueOnce(new Error(`failed with ${fields.access_token}`));
    const result = await getConnectorType('vk').test(fields);
    expect(result).toEqual({ ok: false, error: 'vk_request_failed' });
    expect(JSON.stringify(result)).not.toContain(fields.access_token);
  });
});
