import crypto from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { createOAuthClient } from '../auth/oauthClient';
import { resolveUser } from '../auth/middleware';
import { clearOAuthSession, setOAuthSession } from '../auth/sessionStore';

/**
 * The OAuth login/callback/logout routes from DESIGN.md §7, mounted at
 * `/auth` in src/app.ts. These exist regardless of config.authMode — even
 * in "bot" mode (where Wikibase writes don't need a per-user session) a
 * user may still want to log in for other reasons (e.g. the web form's
 * "logged in as" display), so the flow is always available.
 */
export function createAuthRouter(): Router {
  const router = Router();

  router.get('/login', (req, res) => {
    const client = createOAuthClient();
    const state = crypto.randomBytes(16).toString('hex');
    req.session.oauthState = state;
    res.redirect(client.buildAuthorizationUrl(state));
  });

  router.get('/callback', async (req, res) => {
    const { code, state } = req.query;
    if (typeof code !== 'string' || code.length === 0) {
      res.status(400).json({ error: 'missing_code' });
      return;
    }

    const expectedState = req.session.oauthState;
    delete req.session.oauthState;
    if (expectedState && state !== expectedState) {
      res.status(400).json({ error: 'invalid_state' });
      return;
    }

    try {
      const client = createOAuthClient();
      const token = await client.exchangeCodeForToken(code);
      const profile = await client.fetchProfile(token.accessToken);
      setOAuthSession(req.session, {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: Date.now() + token.expiresInSeconds * 1000,
        username: profile.username,
      });
      res.json({ username: profile.username });
    } catch (err) {
      res.status(502).json({ error: 'oauth_failed', message: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/logout', (req, res) => {
    clearOAuthSession(req.session);
    req.session.destroy((err) => {
      if (err) {
        res.status(500).json({ error: 'logout_failed' });
        return;
      }
      res.json({ ok: true });
    });
  });

  return router;
}

/** GET /api/me (DESIGN.md §8) — mounted from src/routes/api/index.ts, not here, since it lives under /api. */
export const meHandler: RequestHandler = async (req, res) => {
  const user = await resolveUser(req);
  if (!user) {
    res.status(401).json({ error: 'authentication_required' });
    return;
  }
  res.json({ username: user.username, mode: user.mode });
};
