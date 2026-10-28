import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const buildAuthorizationUrl = vi.fn((state?: string) => `https://wiki.example/w/rest.php/oauth2/authorize?state=${state}`);
const exchangeCodeForToken = vi.fn();
const fetchProfile = vi.fn();

vi.mock('../auth/oauthClient', () => ({
  createOAuthClient: () => ({ buildAuthorizationUrl, exchangeCodeForToken, fetchProfile }),
}));

vi.mock('../config', () => ({
  config: {
    wikibaseBaseUrl: 'https://wiki.example',
    authMode: 'oauth',
    oauth: { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://localhost/auth/callback' },
    bot: { username: '', password: '' },
    wikibasePids: { instanceOf: '', formatterUrl: '', formatRegex: '' },
  },
}));

import { createAuthRouter, meHandler } from './auth';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use('/auth', createAuthRouter());
  app.get('/api/me', meHandler);
  return app;
}

beforeEach(() => {
  exchangeCodeForToken.mockReset();
  fetchProfile.mockReset();
  buildAuthorizationUrl.mockClear();
});

describe('GET /auth/login', () => {
  it('redirects to the OAuth authorize URL with a fresh state', async () => {
    const app = buildApp();
    const res = await request(app).get('/auth/login');
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('https://wiki.example/w/rest.php/oauth2/authorize');
    expect(buildAuthorizationUrl).toHaveBeenCalledTimes(1);
  });
});

describe('GET /auth/callback', () => {
  it('rejects a request with no code', async () => {
    const app = buildApp();
    const res = await request(app).get('/auth/callback');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing_code');
  });

  it('exchanges the code, fetches the profile, and stores the session', async () => {
    exchangeCodeForToken.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', expiresInSeconds: 3600, tokenType: 'Bearer' });
    fetchProfile.mockResolvedValue({ username: 'JaneDoe' });

    const app = buildApp();
    const agent = request.agent(app);

    const res = await agent.get('/auth/callback').query({ code: 'auth-code' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ username: 'JaneDoe' });

    const me = await agent.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ username: 'JaneDoe', mode: 'oauth' });
  });

  it('returns 502 when the token exchange fails', async () => {
    exchangeCodeForToken.mockRejectedValue(new Error('bad code'));
    const app = buildApp();
    const res = await request(app).get('/auth/callback').query({ code: 'bad' });
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('oauth_failed');
  });
});

describe('POST /auth/logout', () => {
  it('clears the session', async () => {
    exchangeCodeForToken.mockResolvedValue({ accessToken: 'at', expiresInSeconds: 3600, tokenType: 'Bearer' });
    fetchProfile.mockResolvedValue({ username: 'JaneDoe' });

    const app = buildApp();
    const agent = request.agent(app);
    await agent.get('/auth/callback').query({ code: 'auth-code' });

    const logoutRes = await agent.post('/auth/logout');
    expect(logoutRes.status).toBe(200);

    const me = await agent.get('/api/me');
    expect(me.status).toBe(401);
  });
});

describe('GET /api/me', () => {
  it('401s when not logged in', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/me');
    expect(res.status).toBe(401);
  });
});
