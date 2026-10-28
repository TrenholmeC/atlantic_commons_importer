import { describe, expect, it, vi } from 'vitest';
import { OAuthClient, OAuthError } from './oauthClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeClient(fetchImpl: typeof fetch): OAuthClient {
  return new OAuthClient({
    baseUrl: 'https://atlanticcommons.ca',
    clientId: 'client-abc',
    clientSecret: 'secret-xyz',
    redirectUri: 'http://localhost:3000/auth/callback',
    fetchImpl,
  });
}

describe('OAuthClient.buildAuthorizationUrl', () => {
  it('builds the authorize URL with the required query params', () => {
    const client = makeClient(vi.fn() as unknown as typeof fetch);
    const url = new URL(client.buildAuthorizationUrl());
    expect(url.origin + url.pathname).toBe('https://atlanticcommons.ca/w/rest.php/oauth2/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-abc');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/auth/callback');
  });

  it('includes an optional state param for CSRF protection of the redirect', () => {
    const client = makeClient(vi.fn() as unknown as typeof fetch);
    const url = new URL(client.buildAuthorizationUrl('xyz-state'));
    expect(url.searchParams.get('state')).toBe('xyz-state');
  });
});

describe('OAuthClient.exchangeCodeForToken', () => {
  it('posts the authorization code and parses the token response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, token_type: 'Bearer' }),
    );
    const client = makeClient(fetchImpl as unknown as typeof fetch);

    const token = await client.exchangeCodeForToken('auth-code-1');
    expect(token).toEqual({ accessToken: 'at-1', refreshToken: 'rt-1', expiresInSeconds: 3600, tokenType: 'Bearer' });

    const [calledUrl, init] = fetchImpl.mock.calls[0];
    expect(String(calledUrl)).toBe('https://atlanticcommons.ca/w/rest.php/oauth2/access_token');
    const body = (init as RequestInit).body as URLSearchParams;
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('auth-code-1');
    expect(body.get('client_secret')).toBe('secret-xyz');
  });

  it('throws OAuthError when the wiki reports an OAuth error', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: 'invalid_grant', error_description: 'bad code' }));
    const client = makeClient(fetchImpl as unknown as typeof fetch);
    await expect(client.exchangeCodeForToken('bad-code')).rejects.toThrow(OAuthError);
  });

  it('throws OAuthError on a non-ok HTTP response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 500));
    const client = makeClient(fetchImpl as unknown as typeof fetch);
    await expect(client.exchangeCodeForToken('code')).rejects.toThrow(OAuthError);
  });
});

describe('OAuthClient.refreshToken', () => {
  it('posts grant_type=refresh_token', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ access_token: 'at-2', expires_in: 7200 }));
    const client = makeClient(fetchImpl as unknown as typeof fetch);
    const token = await client.refreshToken('rt-1');
    expect(token.accessToken).toBe('at-2');
    expect(token.expiresInSeconds).toBe(7200);

    const [, init] = fetchImpl.mock.calls[0];
    const body = (init as RequestInit).body as URLSearchParams;
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('rt-1');
  });
});

describe('OAuthClient.fetchProfile', () => {
  it('sends the access token as a Bearer header and parses the username', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ username: 'JaneDoe', sub: 42 }));
    const client = makeClient(fetchImpl as unknown as typeof fetch);

    const profile = await client.fetchProfile('at-1');
    expect(profile).toEqual({ username: 'JaneDoe', sub: 42 });

    const [calledUrl, init] = fetchImpl.mock.calls[0];
    expect(String(calledUrl)).toBe('https://atlanticcommons.ca/w/rest.php/oauth2/resource/profile');
    const headers = new Headers((init as RequestInit).headers);
    expect(headers.get('Authorization')).toBe('Bearer at-1');
  });

  it('throws when the profile response has no username or sub', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}));
    const client = makeClient(fetchImpl as unknown as typeof fetch);
    await expect(client.fetchProfile('at-1')).rejects.toThrow(OAuthError);
  });
});
