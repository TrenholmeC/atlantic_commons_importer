/**
 * Authentication abstraction for talking to the Wikibase action API as a
 * particular identity. See DESIGN.md §7 for the overall auth design and
 * docs/wikibase-api-client.md for implementation notes.
 *
 * Two implementations:
 *  - OAuthAuthenticator: per-session MediaWiki OAuth 2.0 bearer token. This
 *    is the default/primary mode (edits are attributable to the real user).
 *  - BotPasswordAuthenticator: a single shared bot-password identity,
 *    logged in via action=login + cookie reuse. A configurable fallback for
 *    non-interactive/service use (config.authMode === 'bot').
 *
 * Both expose the same `fetch` so WikibaseApiClient doesn't need to know
 * which flavor of auth it's using.
 */
export interface WikibaseAuthenticator {
  /** Perform a fetch against the wiki's api.php with this identity's credentials attached. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** A human-readable identity label, for logging/edit summaries. Best-effort. */
  describe(): string;
}

export class OAuthAuthenticator implements WikibaseAuthenticator {
  constructor(
    private readonly accessToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.accessToken}`);
    return this.fetchImpl(url, { ...init, headers });
  }

  describe(): string {
    return 'oauth-session';
  }
}

export class BotPasswordLoginError extends Error {}

/**
 * MediaWiki bot-password login: fetch a login token, POST action=login with
 * the bot username/password, then reuse the resulting session cookie (and
 * CSRF tokens fetched the same way) for subsequent authenticated requests.
 *
 * Node's native fetch has no automatic cookie jar, so this class keeps a
 * tiny in-memory one and attaches it on every request it makes.
 */
export class BotPasswordAuthenticator implements WikibaseAuthenticator {
  private readonly cookies = new Map<string, string>();
  private loginPromise: Promise<void> | null = null;

  constructor(
    private readonly apiUrl: string,
    private readonly username: string,
    private readonly password: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  describe(): string {
    return this.username ? `bot:${this.username}` : 'bot';
  }

  /** Exposed for tests; forces a re-login on the next request. */
  resetSession(): void {
    this.cookies.clear();
    this.loginPromise = null;
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    await this.ensureLoggedIn();
    return this.rawFetch(url, init);
  }

  private ensureLoggedIn(): Promise<void> {
    if (!this.loginPromise) {
      this.loginPromise = this.login().catch((err) => {
        this.loginPromise = null;
        throw err;
      });
    }
    return this.loginPromise;
  }

  private async login(): Promise<void> {
    if (!this.username || !this.password) {
      throw new BotPasswordLoginError(
        'Bot-password login requested but WIKIBASE_BOT_USERNAME/WIKIBASE_BOT_PASSWORD are not configured.',
      );
    }

    const tokenUrl = new URL(this.apiUrl);
    tokenUrl.searchParams.set('action', 'query');
    tokenUrl.searchParams.set('meta', 'tokens');
    tokenUrl.searchParams.set('type', 'login');
    tokenUrl.searchParams.set('format', 'json');
    const tokenRes = await this.rawFetch(tokenUrl.toString());
    if (!tokenRes.ok) {
      throw new BotPasswordLoginError(`Failed to fetch login token: HTTP ${tokenRes.status}`);
    }
    const tokenBody = (await tokenRes.json()) as { query?: { tokens?: { logintoken?: string } } };
    const loginToken = tokenBody.query?.tokens?.logintoken;
    if (!loginToken) {
      throw new BotPasswordLoginError('Login token missing from response.');
    }

    const body = new URLSearchParams({
      action: 'login',
      lgname: this.username,
      lgpassword: this.password,
      lgtoken: loginToken,
      format: 'json',
    });
    const loginRes = await this.rawFetch(this.apiUrl, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!loginRes.ok) {
      throw new BotPasswordLoginError(`Login request failed: HTTP ${loginRes.status}`);
    }
    const loginBody = (await loginRes.json()) as { login?: { result?: string; reason?: string } };
    if (loginBody.login?.result !== 'Success') {
      throw new BotPasswordLoginError(
        `Bot-password login failed: ${loginBody.login?.result ?? 'unknown'} ${loginBody.login?.reason ?? ''}`.trim(),
      );
    }
  }

  private storeCookies(res: Response): void {
    const headers = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookieHeaders =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie') as string]
          : [];
    for (const cookieStr of setCookieHeaders) {
      const [pair] = cookieStr.split(';');
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (name) this.cookies.set(name, value);
    }
  }

  private cookieHeader(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  private async rawFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookieHeader = this.cookieHeader();
    if (cookieHeader) headers.set('Cookie', cookieHeader);
    const res = await this.fetchImpl(url, { ...init, headers });
    this.storeCookies(res);
    return res;
  }
}
