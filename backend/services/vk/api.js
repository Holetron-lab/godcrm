import axios from 'axios';
import { z } from 'zod';

export const VK_API_VERSION = '5.199';
const apiVersion = z.string().regex(/^\d+\.\d+$/).default(VK_API_VERSION);

export async function callVkApi(method, credentials, params = {}) {
  const version = apiVersion.parse(credentials.api_version || VK_API_VERSION);
  try {
    const { data } = await axios.post(
      `https://api.vk.com/method/${method}`,
      new URLSearchParams({
        ...params,
        access_token: credentials.access_token,
        v: version,
      }).toString(),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        timeout: 10_000,
        validateStatus: () => true,
      }
    );
    if (data?.error) {
      const code = Number(data.error.error_code);
      const error = new Error(Number.isSafeInteger(code) ? `vk_api_${code}` : 'vk_api_error');
      error.code = 'VK_API_ERROR';
      error.vkErrorCode = code;
      throw error;
    }
    if (!data || data.response === undefined) throw new Error('vk_invalid_response');
    return data.response;
  } catch (error) {
    if (['VK_API_ERROR'].includes(error?.code) || error?.message === 'vk_invalid_response') throw error;
    throw new Error('vk_request_failed');
  }
}
