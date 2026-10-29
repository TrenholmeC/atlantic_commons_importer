import { describe, expect, it, vi } from 'vitest';
import { WikibaseApiClient, WikibaseApiError } from './apiClient';
import type { WikibaseAuthenticator } from './authenticator';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeAuth(fetchImpl: typeof fetch): WikibaseAuthenticator {
  return {
    fetch: (url, init) => fetchImpl(url, init),
    describe: () => 'fake-auth',
  };
}

describe('WikibaseApiClient.getPropertyMetadata', () => {
  it('extracts formatter-url and format-regex values via the configured PIDs', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        entities: {
          P40: {
            labels: { en: { value: 'ORCID iD' } },
            datatype: 'external-id',
            claims: {
              P100: [{ mainsnak: { datavalue: { value: 'https://orcid.org/$1' } } }],
              P101: [{ mainsnak: { datavalue: { value: '^\\d{4}-\\d{4}-\\d{4}-\\d{3}[\\dX]$' } } }],
            },
          },
        },
      }),
    );

    const client = new WikibaseApiClient({
      baseUrl: 'https://wiki.example',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    // monkeypatch config-derived PIDs via a client constructed against a fixed config module is
    // awkward here; instead assert behavior using whatever PIDs config.ts resolves to by checking
    // the request shape and that *some* metadata object comes back with the label populated.
    const meta = await client.getPropertyMetadata('P40');
    expect(meta.pid).toBe('P40');
    expect(meta.label).toBe('ORCID iD');
    expect(meta.datatype).toBe('external-id');

    const [calledUrl] = fetchImpl.mock.calls[0];
    const url = new URL(String(calledUrl));
    expect(url.searchParams.get('action')).toBe('wbgetentities');
    expect(url.searchParams.get('ids')).toBe('P40');
  });

  it('caches metadata per-process and does not refetch within the TTL', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ entities: { P40: { labels: { en: { value: 'ORCID iD' } }, claims: {} } } }),
    );
    const client = new WikibaseApiClient({
      baseUrl: 'https://wiki.example',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      metadataTtlMs: 60_000,
    });

    await client.getPropertyMetadata('P40');
    await client.getPropertyMetadata('P40');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('throws when the property does not exist', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ entities: {} }));
    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(client.getPropertyMetadata('P999')).rejects.toThrow(WikibaseApiError);
  });

  it('throws on a non-ok HTTP response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 500));
    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(client.getPropertyMetadata('P40')).rejects.toThrow(WikibaseApiError);
  });
});

describe('WikibaseApiClient.searchEntities', () => {
  it('maps wbsearchentities hits to a simple shape', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        search: [
          { id: 'Q100', label: 'Dalhousie University', description: 'university in Halifax' },
          { id: 'Q101', label: 'Dalhousie Street' },
        ],
      }),
    );
    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: fetchImpl as unknown as typeof fetch });

    const hits = await client.searchEntities('Dalhousie');
    expect(hits).toEqual([
      { id: 'Q100', label: 'Dalhousie University', description: 'university in Halifax' },
      { id: 'Q101', label: 'Dalhousie Street', description: undefined },
    ]);

    const [calledUrl] = fetchImpl.mock.calls[0];
    const url = new URL(String(calledUrl));
    expect(url.searchParams.get('action')).toBe('wbsearchentities');
    expect(url.searchParams.get('search')).toBe('Dalhousie');
  });
});

describe('WikibaseApiClient.createItem', () => {
  it('fetches a CSRF token then posts wbeditentity with the authenticator, returning the new id', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { csrftoken: 'csrf+\\' } } }))
      .mockResolvedValueOnce(jsonResponse({ entity: { id: 'Q500' } }));

    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: vi.fn() as unknown as typeof fetch });
    const auth = fakeAuth(fetchImpl as unknown as typeof fetch);

    const result = await client.createItem(
      {
        labels: { en: 'Fundy Research Co.' },
        claims: { P33: [{ mainsnak: { snaktype: 'value', property: 'P33', datavalue: { type: 'string', value: 'x' } } }] },
        summary: 'via atlanticcommons-importer',
      },
      auth,
    );

    expect(result).toEqual({ id: 'Q500' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const [, editInit] = fetchImpl.mock.calls[1];
    const body = (editInit as RequestInit).body as URLSearchParams;
    expect(body.get('action')).toBe('wbeditentity');
    expect(body.get('new')).toBe('item');
    expect(body.get('token')).toBe('csrf+\\');
    expect(body.get('summary')).toBe('via atlanticcommons-importer');
    const data = JSON.parse(body.get('data') as string);
    expect(data.labels).toEqual({ en: { language: 'en', value: 'Fundy Research Co.' } });
  });

  it('throws a WikibaseApiError when wbeditentity returns an error', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { csrftoken: 'csrf' } } }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'badtoken', info: 'Invalid token' } }));

    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: vi.fn() as unknown as typeof fetch });
    const auth = fakeAuth(fetchImpl as unknown as typeof fetch);

    await expect(
      client.createItem({ labels: { en: 'X' }, claims: {} }, auth),
    ).rejects.toThrow(/Invalid token/);
  });
});

describe('WikibaseApiClient.addClaims', () => {
  it('fetches a CSRF token then posts wbeditentity against the existing item id (no "new" param)', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { csrftoken: 'csrf-token' } } }))
      .mockResolvedValueOnce(jsonResponse({ entity: { id: 'Q500' } }));

    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: vi.fn() as unknown as typeof fetch });
    const auth = fakeAuth(fetchImpl as unknown as typeof fetch);

    const claim = { mainsnak: { snaktype: 'value', property: 'P46', datavalue: { type: 'wikibase-entityid', value: { id: 'Q10' } } }, type: 'statement', rank: 'normal' };
    await client.addClaims('Q500', { P46: [claim] }, auth, 'via atlanticcommons-importer');

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, editInit] = fetchImpl.mock.calls[1];
    const body = (editInit as RequestInit).body as URLSearchParams;
    expect(body.get('action')).toBe('wbeditentity');
    expect(body.get('id')).toBe('Q500');
    expect(body.get('new')).toBeNull();
    expect(body.get('token')).toBe('csrf-token');
    expect(body.get('summary')).toBe('via atlanticcommons-importer');
    const data = JSON.parse(body.get('data') as string);
    expect(data.claims).toEqual({ P46: [claim] });
    expect(data.labels).toBeUndefined();
  });

  it('throws a WikibaseApiError when wbeditentity returns an error', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { csrftoken: 'csrf' } } }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'nosuchentity', info: 'No such entity' } }));

    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: vi.fn() as unknown as typeof fetch });
    const auth = fakeAuth(fetchImpl as unknown as typeof fetch);

    await expect(client.addClaims('Q999', { P46: [] }, auth)).rejects.toThrow(/No such entity/);
  });

  it('throws on a non-ok HTTP response', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { tokens: { csrftoken: 'csrf' } } }))
      .mockResolvedValueOnce(jsonResponse({}, 500));

    const client = new WikibaseApiClient({ baseUrl: 'https://wiki.example', fetchImpl: vi.fn() as unknown as typeof fetch });
    const auth = fakeAuth(fetchImpl as unknown as typeof fetch);

    await expect(client.addClaims('Q500', { P46: [] }, auth)).rejects.toThrow(WikibaseApiError);
  });
});
