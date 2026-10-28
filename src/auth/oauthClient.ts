import { config } from '../config';

export interface OAuthTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds: number;
  tokenType: string;
}

export interface OAuthProfile {
  username: string;
  sub?: string | number;
}

export class OAuthError extends Error {}

export interface OAuthClientOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}

/**
 * MediaWiki OAuth 2.0 authorization-code client, per DESIGN.md §7. All
 * methods are pure wrappers around the wiki's `/w/rest.php/oauth2/*`
 * endpoints — no session/cookie state lives here, see src/auth/sessionStore.ts
 * for where the resulting tokens are kept.
 */
export class OAuthClient {
  constructor(private readonly options: OAuthClientOptions) {}

  private get fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  /** Step 2 of the flow: where to send the user to approve the grant. */
  buildAuthorizationUrl(state?: string): string {
    const url = new URL('/w/rest.php/oauth2/authorize', this.options.baseUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.options.clientId);
    url.searchParams.set('redirect_uri', this.options.redirectUri);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  }

  /** Step 5: exchange the authorization code from the callback for a token pair. */
  async exchangeCodeForToken(code: string): Promise<OAuthTokenResponse> {
    return this.requestToken({ grant_type: 'authorization_code', code, redirect_uri: this.options.redirectUri });
  }

  /** Step 8: transparently refresh an expired access token. */
  async refreshToken(refreshToken: string): Promise<OAuthTokenResponse> {
    return this.requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Step 6: learn the username behind an access token. */
  async fetchProfile(accessToken: string): Promise<OAuthProfile> {
    const url = new URL('/w/rest.php/oauth2/resource/profile', this.options.baseUrl);
    const res = await this.fetchImpl(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new OAuthError(`OAuth profile request failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { username?: string; sub?: string | number };
    const username = json.username ?? (json.sub !== undefined ? String(json.sub) : undefined);
    if (!username) {
      throw new OAuthError('OAuth profile response did not include a username.');
    }
    return { username, sub: json.sub };
  }

  private async requestToken(extra: Record<string, string>): Promise<OAuthTokenResponse> {
    const url = new URL('/w/rest.php/oauth2/access_token', this.options.baseUrl);
    const body = new URLSearchParams({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      ...extra,
    });
    const res = await this.fetchImpl(url.toString(), {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) {
      throw new OAuthError(`OAuth token request failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      error?: string;
      error_description?: string;
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
    };
    if (json.error) {
      throw new OAuthError(`OAuth token error: ${json.error_description ?? json.error}`);
    }
    if (!json.access_token) {
      throw new OAuthError('OAuth token response did not include an access_token.');
    }
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresInSeconds: json.expires_in ?? 4 * 60 * 60,
      tokenType: json.token_type ?? 'Bearer',
    };
  }
}

export function createOAuthClient(): OAuthClient {
  return new OAuthClient({
    baseUrl: config.wikibaseBaseUrl,
    clientId: config.oauth.clientId,
    clientSecret: config.oauth.clientSecret,
    redirectUri: config.oauth.redirectUri,
  });
}
