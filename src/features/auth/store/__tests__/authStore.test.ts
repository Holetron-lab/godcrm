import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../authStore';
import { apiClient } from '@/shared/utils/apiClient';
import { authApi } from '@/features/auth/api/authApi';

describe('useAuthStore', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    apiClient.setAccessToken(null);
    useAuthStore.setState({ user: null, token: null, loading: false, error: null, initialized: false });
  });

  it('stores token on login', async () => {
    vi.spyOn(authApi, 'login').mockResolvedValueOnce({
      data: {
        accessToken: 'jwt-token',
        user: { id: '1', email: 'user@test.com', name: 'User', role: 'owner' }
      }
    } as any);

    await useAuthStore.getState().login({ email: 'user@test.com', password: 'password123' });
    expect(useAuthStore.getState().token).toBe('jwt-token');
    expect(apiClient.getAccessToken()).toBe('jwt-token');
  });

  it('hydrates user during initialize when token exists', async () => {
    useAuthStore.setState({ token: 'existing', user: null, loading: false, error: null, initialized: false });
    vi.spyOn(authApi, 'me').mockResolvedValueOnce({
      data: {
        accessToken: 'existing',
        user: { id: '1', email: 'owner@test.com', name: 'Owner', role: 'owner' }
      }
    } as any);

    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState().user?.email).toBe('owner@test.com');
    expect(useAuthStore.getState().initialized).toBe(true);
  });

  it('finishes initialization as a guest when the session probe returns no content', async () => {
    const request = vi.spyOn(apiClient, 'request').mockResolvedValueOnce(null);
    await useAuthStore.getState().initialize();
    expect(request).toHaveBeenCalledWith('/auth/refresh', {
      method: 'POST', headers: { 'X-Session-Probe': '1' }, skipAuth: true
    });
    expect(useAuthStore.getState()).toMatchObject({ initialized: true, token: null, user: null });
    expect(apiClient.getAccessToken()).toBeNull();
  });

  it('refreshes session from cookie when no token is stored', async () => {
    vi.spyOn(authApi, 'restoreSession').mockResolvedValueOnce({
      data: {
        accessToken: 'refresh-token',
        user: { id: '2', email: 'cookie@test.com', name: 'Cookie', role: 'member' }
      }
    } as any);

    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState().token).toBe('refresh-token');
    expect(useAuthStore.getState().user?.email).toBe('cookie@test.com');
    expect(useAuthStore.getState().initialized).toBe(true);
  });
});
