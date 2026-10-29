import { config } from '../config';
import type { WikibaseAuthenticator } from './authenticator';

export interface PropertyMetadata {
  pid: string;
  label?: string;
  /** The property's real Wikibase datatype (e.g. "wikibase-item"), straight off the entity. */
  datatype?: string;
  formatterUrl?: string;
  formatRegex?: string;
}

export interface SearchHit {
  id: string;
  label: string;
  description?: string;
}

export interface CreateItemPayload {
  labels: Record<string, string>;
  descriptions?: Record<string, string>;
  /** PID -> array of claim objects in wbeditentity's `claims` shape. */
  claims: Record<string, unknown[]>;
  /** Edit summary; see DESIGN.md §12 re: tagging inline-created items. */
  summary?: string;
}

export interface CreatedItem {
  id: string;
}

interface CacheEntry {
  value: PropertyMetadata;
  expiresAt: number;
}

export class WikibaseApiError extends Error {}

function toTermMap(terms: Record<string, string> | undefined): Record<string, { language: string; value: string }> | undefined {
  if (!terms) return undefined;
  const result: Record<string, { language: string; value: string }> = {};
  for (const [language, value] of Object.entries(terms)) {
    result[language] = { language, value };
  }
  return result;
}

function extractStatementValue(entity: unknown, pid: string | undefined): string | undefined {
  if (!pid) return undefined;
  const claims = (entity as { claims?: Record<string, unknown[]> } | undefined)?.claims?.[pid];
  if (!claims || claims.length === 0) return undefined;
  const mainsnak = (claims[0] as { mainsnak?: { datavalue?: { value?: unknown } } }).mainsnak;
  const value = mainsnak?.datavalue?.value;
  return typeof value === 'string' ? value : undefined;
}

export interface WikibaseApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Property metadata cache TTL in ms; see DESIGN.md §5.2. */
  metadataTtlMs?: number;
}

/**
 * Thin wrapper around the MediaWiki/Wikibase action API
 * (`${baseUrl}/w/api.php`). See docs/wikibase-api-client.md for response
 * shape notes and docs/auth.md for how a WikibaseAuthenticator is selected.
 */
export class WikibaseApiClient {
  readonly apiUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly metadataTtlMs: number;
  private readonly metadataCache = new Map<string, CacheEntry>();

  constructor(options: WikibaseApiClientOptions = {}) {
    const baseUrl = options.baseUrl ?? config.wikibaseBaseUrl;
    this.apiUrl = `${baseUrl.replace(/\/$/, '')}/w/api.php`;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.metadataTtlMs = options.metadataTtlMs ?? 10 * 60 * 1000;
  }

  /**
   * wbgetentities for a property entity, extracting the formatter-URL and
   * format-regex values via the PIDs configured in config.wikibasePids.
   * Cached per-process with a TTL (DESIGN.md §5.2).
   */
  async getPropertyMetadata(pid: string): Promise<PropertyMetadata> {
    const now = Date.now();
    const cached = this.metadataCache.get(pid);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const url = new URL(this.apiUrl);
    url.searchParams.set('action', 'wbgetentities');
    url.searchParams.set('ids', pid);
    url.searchParams.set('format', 'json');

    const res = await this.fetchImpl(url.toString());
    if (!res.ok) {
      throw new WikibaseApiError(`wbgetentities failed for ${pid}: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { entities?: Record<string, unknown> };
    const entity = body.entities?.[pid];
    if (!entity) {
      throw new WikibaseApiError(`Property ${pid} was not found on the wiki.`);
    }

    const label = (entity as { labels?: Record<string, { value?: string }> }).labels?.en?.value;
    const datatype = (entity as { datatype?: string }).datatype;
    const metadata: PropertyMetadata = {
      pid,
      label,
      datatype,
      formatterUrl: extractStatementValue(entity, config.wikibasePids.formatterUrl),
      formatRegex: extractStatementValue(entity, config.wikibasePids.formatRegex),
    };
    this.metadataCache.set(pid, { value: metadata, expiresAt: now + this.metadataTtlMs });
    return metadata;
  }

  /** wbsearchentities — backs wikibase-item/-property autocomplete and label disambiguation. */
  async searchEntities(
    search: string,
    opts: { language?: string; type?: 'item' | 'property'; limit?: number } = {},
  ): Promise<SearchHit[]> {
    const url = new URL(this.apiUrl);
    url.searchParams.set('action', 'wbsearchentities');
    url.searchParams.set('search', search);
    url.searchParams.set('language', opts.language ?? 'en');
    url.searchParams.set('type', opts.type ?? 'item');
    url.searchParams.set('limit', String(opts.limit ?? 10));
    url.searchParams.set('format', 'json');

    const res = await this.fetchImpl(url.toString());
    if (!res.ok) {
      throw new WikibaseApiError(`wbsearchentities failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      search?: Array<{ id: string; label?: string; description?: string }>;
    };
    return (body.search ?? []).map((hit) => ({
      id: hit.id,
      label: hit.label ?? hit.id,
      description: hit.description,
    }));
  }

  /** Fetches a CSRF token using the given identity (required by all MediaWiki write actions). */
  private async getCsrfToken(auth: WikibaseAuthenticator): Promise<string> {
    const url = new URL(this.apiUrl);
    url.searchParams.set('action', 'query');
    url.searchParams.set('meta', 'tokens');
    url.searchParams.set('type', 'csrf');
    url.searchParams.set('format', 'json');

    const res = await auth.fetch(url.toString());
    if (!res.ok) {
      throw new WikibaseApiError(`Failed to fetch CSRF token: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { query?: { tokens?: { csrftoken?: string } } };
    const token = body.query?.tokens?.csrftoken;
    if (!token) {
      throw new WikibaseApiError('CSRF token missing from response.');
    }
    return token;
  }

  /**
   * wbeditentity (new=item). Authenticated via the injected
   * WikibaseAuthenticator — either an OAuthAuthenticator (edits attributed
   * to the logged-in user) or a BotPasswordAuthenticator (shared service
   * identity), selected upstream by config.authMode.
   */
  async createItem(payload: CreateItemPayload, auth: WikibaseAuthenticator): Promise<CreatedItem> {
    const token = await this.getCsrfToken(auth);

    const data: Record<string, unknown> = {
      labels: toTermMap(payload.labels),
      claims: payload.claims,
    };
    const descriptions = toTermMap(payload.descriptions);
    if (descriptions) data.descriptions = descriptions;

    const body = new URLSearchParams({
      action: 'wbeditentity',
      new: 'item',
      token,
      format: 'json',
      data: JSON.stringify(data),
    });
    if (payload.summary) body.set('summary', payload.summary);

    const res = await auth.fetch(this.apiUrl, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) {
      throw new WikibaseApiError(`wbeditentity failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { error?: { code?: string; info?: string }; entity?: { id?: string } };
    if (json.error) {
      throw new WikibaseApiError(`wbeditentity error: ${json.error.info ?? json.error.code ?? 'unknown error'}`);
    }
    const id = json.entity?.id;
    if (!id) {
      throw new WikibaseApiError('wbeditentity response did not include a new entity id.');
    }
    return { id };
  }

  /**
   * wbeditentity (id=<qid>, no `new`) — adds claims to an *existing* item,
   * merging them into whatever claims it already has (omitting `clear`
   * leaves everything else on the item untouched). Used by the resolver's
   * post-creation "implied statements" pass
   * (src/resolver/impliedStatements.ts) to add a reciprocal statement on
   * another item created in the same submission — never intended for
   * editing an arbitrary pre-existing item. Reuses the same CSRF-token
   * fetch as createItem(); see docs/wikibase-api-client.md.
   */
  async addClaims(qid: string, claims: Record<string, unknown[]>, auth: WikibaseAuthenticator, summary?: string): Promise<void> {
    const token = await this.getCsrfToken(auth);

    const body = new URLSearchParams({
      action: 'wbeditentity',
      id: qid,
      token,
      format: 'json',
      data: JSON.stringify({ claims }),
    });
    if (summary) body.set('summary', summary);

    const res = await auth.fetch(this.apiUrl, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) {
      throw new WikibaseApiError(`wbeditentity failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { error?: { code?: string; info?: string } };
    if (json.error) {
      throw new WikibaseApiError(`wbeditentity error: ${json.error.info ?? json.error.code ?? 'unknown error'}`);
    }
  }
}
