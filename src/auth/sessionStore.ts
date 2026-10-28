import 'express-session';
import type { Session, SessionData } from 'express-session';

/** The OAuth token pair + username kept server-side on the session (DESIGN.md §7). */
export interface OAuthSessionData {
  accessToken: string;
  refreshToken?: string;
  /** epoch ms when the access token stops being valid. */
  expiresAt: number;
  username: string;
}

declare module 'express-session' {
  interface SessionData {
    oauth?: OAuthSessionData;
    /** Double-submit CSRF token for the web form (DESIGN.md §9/§11); typed here for reuse. */
    csrfToken?: string;
    /** `state` sent to /auth/login's authorize redirect, checked on /auth/callback. */
    oauthState?: string;
  }
}

export type SessionLike = Session & Partial<SessionData>;

export function getOAuthSession(session: SessionLike): OAuthSessionData | undefined {
  return session.oauth;
}

export function setOAuthSession(session: SessionLike, data: OAuthSessionData): void {
  session.oauth = data;
}

export function clearOAuthSession(session: SessionLike): void {
  delete session.oauth;
}

/** `skewMs` lets callers refresh slightly before the token actually expires. */
export function isOAuthSessionExpired(data: OAuthSessionData, skewMs = 0): boolean {
  return Date.now() + skewMs >= data.expiresAt;
}
