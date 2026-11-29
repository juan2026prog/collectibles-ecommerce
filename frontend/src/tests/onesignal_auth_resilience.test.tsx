import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, act, waitFor } from '@testing-library/react';

const {
  mockOnAuthStateChange,
  mockGetSession,
  mockFrom,
  mockLoginOneSignalUser,
  mockLogoutOneSignalUser,
} = vi.hoisted(() => ({
  mockOnAuthStateChange: vi.fn(),
  mockGetSession: vi.fn(),
  mockFrom: vi.fn(),
  mockLoginOneSignalUser: vi.fn(),
  mockLogoutOneSignalUser: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: mockOnAuthStateChange,
      getSession: mockGetSession,
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
    from: mockFrom,
  },
}));

vi.mock('../lib/pushNotifications', () => ({
  loginOneSignalUser: mockLoginOneSignalUser,
  logoutOneSignalUser: mockLogoutOneSignalUser,
}));

import { AuthProvider, useAuth } from '../contexts/AuthContext';

function AuthProbe() {
  const { user, loading } = useAuth();
  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'auth-loading' }, String(loading)),
    React.createElement('span', { 'data-testid': 'auth-user' }, user?.id ?? 'none')
  );
}

describe('AuthContext OneSignal Resilience & Auth Events', () => {
  let authCallback: ((event: string, session: any) => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authCallback = null;

    mockOnAuthStateChange.mockImplementation((cb: (event: string, session: any) => void) => {
      authCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    mockGetSession.mockResolvedValue({ data: { session: null } });

    mockFrom.mockImplementation((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => {
          if (table === 'profiles') {
            return {
              maybeSingle: vi.fn().mockResolvedValue({
                data: { id: 'user-1', email: 'buyer@collectibles.com.uy', role: 'customer', is_admin: false },
                error: null,
              }),
            };
          }
          return Promise.resolve({ data: [], error: null });
        }),
      })),
    }));
  });

  it('handles INITIAL_SESSION, SIGNED_IN, TOKEN_REFRESHED, and SIGNED_OUT without blocking auth when OneSignal fails', async () => {
    mockLoginOneSignalUser.mockRejectedValue(new Error('Can only be used on: https://collectibles.uy'));
    mockLogoutOneSignalUser.mockRejectedValue(new Error('SDK already initialized'));

    render(React.createElement(AuthProvider, null, React.createElement(AuthProbe)));
    expect(authCallback).toBeTypeOf('function');

    const fakeSession = { user: { id: 'user-1', email: 'buyer@collectibles.com.uy' } };

    // 1. INITIAL_SESSION
    await act(async () => {
      authCallback!('INITIAL_SESSION', fakeSession);
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-user').textContent).toBe('user-1');
      expect(screen.getByTestId('auth-loading').textContent).toBe('false');
    });
    expect(mockLoginOneSignalUser).toHaveBeenCalledTimes(1);
    expect(mockLoginOneSignalUser).toHaveBeenCalledWith('user-1');

    // 2. SIGNED_IN for same user -> no redundant OneSignal login
    await act(async () => {
      authCallback!('SIGNED_IN', fakeSession);
    });
    expect(mockLoginOneSignalUser).toHaveBeenCalledTimes(1);

    // 3. TOKEN_REFRESHED for same user -> no redundant OneSignal login
    await act(async () => {
      authCallback!('TOKEN_REFRESHED', fakeSession);
    });
    expect(mockLoginOneSignalUser).toHaveBeenCalledTimes(1);

    // 4. SIGNED_OUT -> clears auth state cleanly even if OneSignal logout rejects
    await act(async () => {
      authCallback!('SIGNED_OUT', null);
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-user').textContent).toBe('none');
      expect(screen.getByTestId('auth-loading').textContent).toBe('false');
    });
    expect(mockLogoutOneSignalUser).toHaveBeenCalledTimes(1);
    expect(mockLogoutOneSignalUser).toHaveBeenCalledWith('user-1');
  });
});
