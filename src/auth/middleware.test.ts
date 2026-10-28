import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const refreshTokenMock = vi.fn();

vi.mock('../config', () => ({
  config: {
    wikibaseBaseUrl: 'https://wiki.example',
    authMode: 'oauth' as 'oauth' | 'bot',
    oauth: { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://localhost/cb' },
    bot: { username: 'ImportBot', password: 'pw' },
    wikibasePids: { instanceOf: '', formatterUrl: '', formatRegex: '' },
  },
}));

vi.mock('./oauthClient', () => ({
  createOAuthClient: () => ({ refreshToken: refreshTokenMock }),
}));

import { config } from '../config';
import { attachUser, requireAuth } from './middleware';
import { setOAuthSession, type SessionLike } from './sessionStore';

function fakeReq(session: SessionLike): Request {
  return { session } as unknown as Request;
}

function fakeRes(): Response & { statusCode?: number; body?: unknown } {
  const res: Partial<Response> & { statusCode?: number; body?: unknown } = {};
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res as Response;
  }) as unknown as Response['status'];
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res as Response;
  }) as unknown as Response['json'];
  return res as Response & { statusCode?: number; body?: unknown };
}

beforeEach(() => {
  refreshTokenMock.mockReset();
  (config as { authMode: string }).authMode = 'oauth';
});

describe('requireAuth (oauth mode)', () => {
  it('401s when there is no session', async () => {
    const req = fakeReq({} as SessionLike);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('attaches req.user and calls next() for a valid, non-expired session', async () => {
    const session = {} as SessionLike;
    setOAuthSession(session, { accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 60 * 60_000, username: 'Jane' });
    const req = fakeReq(session);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual({ username: 'Jane', mode: 'oauth' });
  });

  it('transparently refreshes a near-expired access token', async () => {
    const session = {} as SessionLike;
    setOAuthSession(session, { accessToken: 'old-at', refreshToken: 'rt', expiresAt: Date.now() + 1000, username: 'Jane' });
    refreshTokenMock.mockResolvedValue({ accessToken: 'new-at', refreshToken: 'new-rt', expiresInSeconds: 3600 });
    const req = fakeReq(session);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(refreshTokenMock).toHaveBeenCalledWith('rt');
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual({ username: 'Jane', mode: 'oauth' });
    expect(session.oauth?.accessToken).toBe('new-at');
  });

  it('401s and clears the session when refresh fails', async () => {
    const session = {} as SessionLike;
    setOAuthSession(session, { accessToken: 'old-at', refreshToken: 'rt', expiresAt: Date.now() + 1000, username: 'Jane' });
    refreshTokenMock.mockRejectedValue(new Error('refresh failed'));
    const req = fakeReq(session);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(session.oauth).toBeUndefined();
  });

  it('401s without attempting a refresh when there is no refresh token', async () => {
    const session = {} as SessionLike;
    setOAuthSession(session, { accessToken: 'old-at', expiresAt: Date.now() - 1000, username: 'Jane' });
    const req = fakeReq(session);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(refreshTokenMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

describe('attachUser (oauth mode)', () => {
  it('leaves req.user undefined but still calls next() when unauthenticated', async () => {
    const req = fakeReq({} as SessionLike);
    const res = fakeRes();
    const next = vi.fn();

    await attachUser(req, res, next);

    expect(req.user).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('bot mode', () => {
  it('requireAuth always attaches the bot identity, no session required', async () => {
    (config as { authMode: string }).authMode = 'bot';
    const req = fakeReq({} as SessionLike);
    const res = fakeRes();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual({ username: 'ImportBot', mode: 'bot' });
  });
});
