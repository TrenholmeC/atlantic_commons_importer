import type { Request } from 'express';
import { config } from '../config';
import { getOAuthSession } from '../auth/sessionStore';
import { BotPasswordAuthenticator, OAuthAuthenticator, type WikibaseAuthenticator } from './authenticator';

export class NoWikibaseSessionError extends Error {}

let sharedBotAuthenticator: BotPasswordAuthenticator | undefined;

function getBotAuthenticator(apiUrl: string): BotPasswordAuthenticator {
  if (!sharedBotAuthenticator) {
    sharedBotAuthenticator = new BotPasswordAuthenticator(apiUrl, config.bot.username, config.bot.password);
  }
  return sharedBotAuthenticator;
}

/**
 * Picks the WikibaseAuthenticator that should perform writes for `req`, per
 * config.authMode (DESIGN.md §7):
 *  - "bot": a single shared BotPasswordAuthenticator, reused (and its login
 *    session cached) across every request — the fallback for non-
 *    interactive/service use.
 *  - "oauth" (default): a fresh OAuthAuthenticator built from the access
 *    token on req.session. Callers must run `requireAuth` first so the
 *    token is guaranteed present and fresh; this throws otherwise.
 */
export function createAuthenticatorForRequest(req: Request, apiUrl: string): WikibaseAuthenticator {
  if (config.authMode === 'bot') {
    return getBotAuthenticator(apiUrl);
  }
  const session = getOAuthSession(req.session);
  if (!session) {
    throw new NoWikibaseSessionError('No OAuth session available to authenticate this Wikibase request.');
  }
  return new OAuthAuthenticator(session.accessToken);
}

/** Test-only escape hatch: forgets the shared bot authenticator so tests don't leak state. */
export function resetSharedBotAuthenticatorForTests(): void {
  sharedBotAuthenticator = undefined;
}
