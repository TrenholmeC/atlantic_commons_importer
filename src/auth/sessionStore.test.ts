import { describe, expect, it } from 'vitest';
import {
  clearOAuthSession,
  getOAuthSession,
  isOAuthSessionExpired,
  setOAuthSession,
  type SessionLike,
} from './sessionStore';

function fakeSession(): SessionLike {
  return {} as SessionLike;
}

describe('sessionStore', () => {
  it('round-trips an OAuth session via set/get', () => {
    const session = fakeSession();
    expect(getOAuthSession(session)).toBeUndefined();

    setOAuthSession(session, { accessToken: 'at', refreshToken: 'rt', expiresAt: 123, username: 'Jane' });
    expect(getOAuthSession(session)).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresAt: 123, username: 'Jane' });
  });

  it('clears a stored session', () => {
    const session = fakeSession();
    setOAuthSession(session, { accessToken: 'at', expiresAt: 123, username: 'Jane' });
    clearOAuthSession(session);
    expect(getOAuthSession(session)).toBeUndefined();
  });

  it('reports expiry correctly, with an optional skew margin', () => {
    const future = { accessToken: 'at', expiresAt: Date.now() + 60_000, username: 'Jane' };
    expect(isOAuthSessionExpired(future)).toBe(false);
    // treat as expired a bit early via a positive skew
    expect(isOAuthSessionExpired(future, 120_000)).toBe(true);

    const past = { accessToken: 'at', expiresAt: Date.now() - 1, username: 'Jane' };
    expect(isOAuthSessionExpired(past)).toBe(true);
  });
});
