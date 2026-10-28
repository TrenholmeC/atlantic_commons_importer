import { describe, expect, it, vi } from 'vitest';
import { BotPasswordAuthenticator, BotPasswordLoginError, OAuthAuthenticator } from './authenticator';

function jsonResponse(body: unknown, init: { status?: number; setCookie?: string[] } = {}): Response {
  const headers = new Headers();
  const cookies = init.setCookie ?? [];
  // Response's Headers doesn't support multiple same-name values via the constructor;
  // append each Set-Cookie individually so getSetCookie() returns all of them.
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

describe('OAuthAuthenticator', () => {
  it('attaches a Bearer Authorization header to every request', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const auth = new OAuthAuthenticator('tok-123', fetchImpl as unknown as typeof fetch);

    await auth.fetch('https://wiki.example/w/api.php');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0];
    const headers = new Headers((init as RequestInit).headers);
    expect(headers.get('Authorization')).toBe('Bearer tok-123');
  });

  it('describes itself without leaking the token', () => {
    const auth = new OAuthAuthenticator('tok-123');
    expect(auth.describe()).toBe('oauth-session');
  });
});

describe('BotPasswordAuthenticator', () => {
  it('logs in once (token fetch + action=login) then reuses the session cookie', async () => {
    const fetchImpl = vi
      .fn()
      // 1. login token fetch
      .mockResolvedValueOnce(
        jsonResponse({ query: { tokens: { logintoken: 'ltoken+\\' } } }, { setCookie: ['session=abc; Path=/'] }),
      )
      // 2. action=login POST
      .mockResolvedValueOnce(jsonResponse({ login: { result: 'Success' } }, { setCookie: ['session=real; Path=/'] }))
      // 3. the actual request the caller wanted
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      // 4. a second request reusing the existing session (no re-login)
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const auth = new BotPasswordAuthenticator(
      'https://wiki.example/w/api.php',
      'ImportBot',
      'secret-pass',
      fetchImpl as unknown as typeof fetch,
    );

    const res = await auth.fetch('https://wiki.example/w/api.php?action=query');
    expect(await res.json()).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    // the final request should carry the cookie obtained during login
    const [, finalInit] = fetchImpl.mock.calls[2];
    const headers = new Headers((finalInit as RequestInit).headers);
    expect(headers.get('Cookie')).toContain('session=real');

    // a second call should not log in again
    await auth.fetch('https://wiki.example/w/api.php?action=query');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('rejects when login credentials are missing', async () => {
    const fetchImpl = vi.fn();
    const auth = new BotPasswordAuthenticator('https://wiki.example/w/api.php', '', '', fetchImpl as unknown as typeof fetch);
    await expect(auth.fetch('https://wiki.example/w/api.php')).rejects.toThrow(BotPasswordLoginError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('throws when the wiki reports a login failure', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { logintoken: 'ltoken' } } }))
      .mockResolvedValueOnce(jsonResponse({ login: { result: 'WrongPass' } }));

    const auth = new BotPasswordAuthenticator(
      'https://wiki.example/w/api.php',
      'ImportBot',
      'wrong',
      fetchImpl as unknown as typeof fetch,
    );

    await expect(auth.fetch('https://wiki.example/w/api.php')).rejects.toThrow(BotPasswordLoginError);
  });

  it('retries login after a failed attempt instead of caching the failure', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { logintoken: 'ltoken' } } }))
      .mockResolvedValueOnce(jsonResponse({ login: { result: 'WrongPass' } }))
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { logintoken: 'ltoken2' } } }))
      .mockResolvedValueOnce(jsonResponse({ login: { result: 'Success' } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const auth = new BotPasswordAuthenticator(
      'https://wiki.example/w/api.php',
      'ImportBot',
      'secret',
      fetchImpl as unknown as typeof fetch,
    );

    await expect(auth.fetch('https://wiki.example/w/api.php')).rejects.toThrow(BotPasswordLoginError);
    const res = await auth.fetch('https://wiki.example/w/api.php');
    expect(await res.json()).toEqual({ ok: true });
  });
});
