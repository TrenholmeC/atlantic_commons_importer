import 'dotenv/config';

/**
 * WIKIBASE_AUTH_MODE selects how the service authenticates its Wikibase
 * writes (see DESIGN.md §7):
 *  - "oauth" (default): per-session MediaWiki OAuth 2.0. Edits are
 *    attributed to whichever wiki account logged in via /auth/login.
 *  - "bot": a single shared bot-password identity (WIKIBASE_BOT_USERNAME/
 *    WIKIBASE_BOT_PASSWORD), for non-interactive/service use where no
 *    per-user browser login is possible. All edits land under that one
 *    bot account.
 */
function readAuthMode(): 'oauth' | 'bot' {
  const raw = (process.env.WIKIBASE_AUTH_MODE ?? 'oauth').toLowerCase();
  return raw === 'bot' ? 'bot' : 'oauth';
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  wikibaseBaseUrl: process.env.WIKIBASE_BASE_URL ?? 'https://atlanticcommons.ca',
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-secret-change-me',
  authMode: readAuthMode(),
  oauth: {
    clientId: process.env.OAUTH_CLIENT_ID ?? '',
    clientSecret: process.env.OAUTH_CLIENT_SECRET ?? '',
    redirectUri: process.env.OAUTH_REDIRECT_URI ?? 'http://localhost:3000/auth/callback',
  },
  bot: {
    username: process.env.WIKIBASE_BOT_USERNAME ?? '',
    password: process.env.WIKIBASE_BOT_PASSWORD ?? '',
  },
  wikibasePids: {
    instanceOf: process.env.WIKIBASE_INSTANCE_OF_PID ?? '',
    formatterUrl: process.env.WIKIBASE_FORMATTER_URL_PID ?? '',
    formatRegex: process.env.WIKIBASE_FORMAT_REGEX_PID ?? '',
  },
} as const;

export type Config = typeof config;
