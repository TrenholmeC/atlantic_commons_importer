import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  wikibaseBaseUrl: process.env.WIKIBASE_BASE_URL ?? 'https://atlanticcommons.ca',
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-secret-change-me',
  oauth: {
    clientId: process.env.OAUTH_CLIENT_ID ?? '',
    clientSecret: process.env.OAUTH_CLIENT_SECRET ?? '',
    redirectUri: process.env.OAUTH_REDIRECT_URI ?? 'http://localhost:3000/auth/callback',
  },
  wikibasePids: {
    instanceOf: process.env.WIKIBASE_INSTANCE_OF_PID ?? '',
    formatterUrl: process.env.WIKIBASE_FORMATTER_URL_PID ?? '',
    formatRegex: process.env.WIKIBASE_FORMAT_REGEX_PID ?? '',
  },
} as const;

export type Config = typeof config;
