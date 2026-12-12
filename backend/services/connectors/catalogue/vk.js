import { z } from 'zod';
import { callVkApi } from '../../vk/api.js';

const fieldsSchema = z.object({
  access_token: z.string().trim().min(1).max(512),
  group_id: z.string().trim().regex(/^[1-9]\d{0,18}$/),
  transport: z.enum(['callback', 'longpoll']),
  callback_secret: z.string().trim().max(50).optional(),
  api_version: z.string().trim().regex(/^\d+\.\d+$/).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.transport === 'callback' && !value.callback_secret) {
    ctx.addIssue({ code: 'custom', path: ['callback_secret'], message: 'Callback secret is required' });
  }
});

const groupResponse = z.object({
  groups: z.array(z.object({
    id: z.number().int().positive(),
    name: z.string().min(1),
    screen_name: z.string().optional(),
    photo_200: z.string().url().optional(),
  }).passthrough()).min(1),
}).passthrough();

const permissionsResponse = z.object({
  mask: z.number().int().nonnegative(),
  permissions: z.array(z.object({ setting: z.string().min(1) }).passthrough()),
}).passthrough();

const vk = {
  slug: 'vk',
  display_name: 'VK Community',
  icon: 'VK',
  auth_kind: 'api_key',
  scopes_default: ['messages'],
  scopes_choices: [
    { label: 'Community messages', value: 'messages' },
    { label: 'Manage Callback and Long Poll', value: 'manage' },
    { label: 'Photo uploads', value: 'photos' },
    { label: 'Document uploads', value: 'docs' },
  ],
  fields: [
    { key: 'access_token', label: 'Community access token', type: 'password', required: true },
    { key: 'group_id', label: 'Community ID', type: 'text', required: true },
    {
      key: 'transport', label: 'Event transport', type: 'select', required: true, default: 'callback',
      options: [
        { label: 'Callback API', value: 'callback' },
        { label: 'Bots Long Poll API', value: 'longpoll' },
      ],
    },
    { key: 'callback_secret', label: 'Callback secret (Callback API only)', type: 'password', required: false },
    { key: 'api_version', label: 'VK API version (default 5.199)', type: 'text', required: false, default: '5.199' },
  ],
  refresh_supported: false,

  validateBody(body) {
    const parsed = fieldsSchema.safeParse(body?.fields);
    return parsed.success
      ? { ok: true }
      : { ok: false, error: 'Provide a community token, positive group ID, transport and Callback secret when required.' };
  },

  async test(decrypted) {
    const parsed = fieldsSchema.safeParse(decrypted);
    if (!parsed.success) return { ok: false, error: 'vk_invalid_credentials' };
    const credentials = parsed.data;
    try {
      const groups = groupResponse.parse(await callVkApi('groups.getById', credentials, {
        group_ids: credentials.group_id,
      })).groups;
      const group = groups.find(item => item.id === Number(credentials.group_id));
      if (!group) return { ok: false, error: 'vk_group_mismatch' };
      const permissions = permissionsResponse.parse(
        await callVkApi('groups.getTokenPermissions', credentials)
      ).permissions.map(item => item.setting);
      if (!permissions.includes('messages')) return { ok: false, error: 'vk_messages_permission_required' };
      return {
        ok: true,
        account_label: group.name,
        scopes_granted: permissions,
        identity: {
          sub: `vk:community:${group.id}`,
          name: group.name,
          picture: group.photo_200 || null,
          profile: { id: group.id, screen_name: group.screen_name || null },
        },
      };
    } catch (error) {
      return { ok: false, error: error?.message || 'vk_request_failed' };
    }
  },
};

export default vk;
