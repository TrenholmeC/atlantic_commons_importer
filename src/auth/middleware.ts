import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { createOAuthClient } from './oauthClient';
import { clearOAuthSession, getOAuthSession, isOAuthSessionExpired, setOAuthSession } from './sessionStore';

export interface AuthenticatedUser {
  username: string;
  mode: 'oauth' | 'bot';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

const REFRESH_SKEW_MS = 60_000;

/**
 * Resolves the current session to an AuthenticatedUser, transparently
 * refreshing an expired OAuth access token (DESIGN.md §7 step 8). Returns
 * undefined if there is no valid session (and the caller should treat the
 * request as unauthenticated) when authMode is "oauth".
 *
 * In "bot" mode there is no per-user session to check — the whole service
 * acts as the configured bot identity, so this always resolves.
 */
export async function resolveUser(req: Request): Promise<AuthenticatedUser | undefined> {
  if (config.authMode === 'bot') {
    return { username: config.bot.username || 'bot', mode: 'bot' };
  }

  const session = getOAuthSession(req.session);
  if (!session) return undefined;

  if (!isOAuthSessionExpired(session, REFRESH_SKEW_MS)) {
    return { username: session.username, mode: 'oauth' };
  }

  if (!session.refreshToken) {
    clearOAuthSession(req.session);
    return undefined;
  }

  try {
    const client = createOAuthClient();
    const refreshed = await client.refreshToken(session.refreshToken);
    setOAuthSession(req.session, {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? session.refreshToken,
      expiresAt: Date.now() + refreshed.expiresInSeconds * 1000,
      username: session.username,
    });
    return { username: session.username, mode: 'oauth' };
  } catch {
    clearOAuthSession(req.session);
    return undefined;
  }
}

/** Populates req.user if there's a valid session, but never 401s. */
export async function attachUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  req.user = await resolveUser(req);
  next();
}

/** 401s unless there's a valid session/user (or authMode === "bot"). */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = await resolveUser(req);
  if (!user) {
    res.status(401).json({ error: 'authentication_required' });
    return;
  }
  req.user = user;
  next();
}
