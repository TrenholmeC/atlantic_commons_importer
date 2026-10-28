import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

vi.mock('../config', () => ({
  config: {
    wikibaseBaseUrl: 'https://wiki.example',
    authMode: 'oauth' as 'oauth' | 'bot',
    oauth: { clientId: '', clientSecret: '', redirectUri: '' },
    bot: { username: 'ImportBot', password: 'pw' },
    wikibasePids: { instanceOf: '', formatterUrl: '', formatRegex: '' },
  },
}));

import { config } from '../config';
import {
  createAuthenticatorForRequest,
  NoWikibaseSessionError,
  resetSharedBotAuthenticatorForTests,
} from './authenticatorFactory';
import { BotPasswordAuthenticator, OAuthAuthenticator } from './authenticator';
import { setOAuthSession, type SessionLike } from '../auth/sessionStore';

function fakeReq(session: SessionLike): Request {
  return { session } as unknown as Request;
}

beforeEach(() => {
  (config as { authMode: string }).authMode = 'oauth';
  resetSharedBotAuthenticatorForTests();
});

describe('createAuthenticatorForRequest — oauth mode', () => {
  it('builds an OAuthAuthenticator from the session access token', () => {
    const session = {} as SessionLike;
    setOAuthSession(session, { accessToken: 'at-1', expiresAt: Date.now() + 60_000, username: 'Jane' });
    const auth = createAuthenticatorForRequest(fakeReq(session), 'https://wiki.example/w/api.php');
    expect(auth).toBeInstanceOf(OAuthAuthenticator);
  });

  it('throws when there is no OAuth session', () => {
    expect(() => createAuthenticatorForRequest(fakeReq({} as SessionLike), 'https://wiki.example/w/api.php')).toThrow(
      NoWikibaseSessionError,
    );
  });
});

describe('createAuthenticatorForRequest — bot mode', () => {
  it('returns a shared BotPasswordAuthenticator regardless of session state', () => {
    (config as { authMode: string }).authMode = 'bot';
    const authA = createAuthenticatorForRequest(fakeReq({} as SessionLike), 'https://wiki.example/w/api.php');
    const authB = createAuthenticatorForRequest(fakeReq({} as SessionLike), 'https://wiki.example/w/api.php');
    expect(authA).toBeInstanceOf(BotPasswordAuthenticator);
    expect(authA).toBe(authB);
  });
});
