import express, { type Express } from 'express';
import session from 'express-session';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({
  config: {
    wikibaseBaseUrl: 'https://wiki.example',
    authMode: 'oauth' as 'oauth' | 'bot',
    oauth: { clientId: '', clientSecret: '', redirectUri: '' },
    bot: { username: '', password: '' },
    wikibasePids: { instanceOf: 'P10', formatterUrl: '', formatRegex: '' },
  },
}));

import { createItemsRouter } from './items';
import { setOAuthSession } from '../../auth/sessionStore';
import type { ItemSchema } from '../../schema/schemaTypes';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { WikibaseApiClient, CreatedItem, PropertyMetadata, SearchHit } from '../../wikibase/apiClient';

function fakeRegistry(schemas: ItemSchema[]): SchemaRegistry {
  const map = new Map(schemas.map((s) => [s.id, s]));
  return { get: (id: string) => map.get(id), list: () => Array.from(map.values()) } as unknown as SchemaRegistry;
}

const organizationSchema: ItemSchema = {
  id: 'organization',
  label: { en: 'Organization' },
  description: { en: 'An organization.' },
  labelLanguages: ['en'],
  instanceOf: ['Q50'],
  properties: [],
};

const personSchema: ItemSchema = {
  id: 'person',
  label: { en: 'Person' },
  description: { en: 'A person.' },
  labelLanguages: ['en'],
  instanceOf: ['Q5'],
  properties: [
    {
      pid: 'P18',
      datatype: 'wikibase-item',
      labels: { en: 'employer' },
      cardinality: { min: 0, max: null },
      allowInlineCreation: true,
      inlineSchema: 'organization',
    },
  ],
};

const albumSchema: ItemSchema = {
  id: 'album',
  label: { en: 'Album' },
  description: { en: 'An album.' },
  labelLanguages: ['en'],
  instanceOf: ['Q60'],
  properties: [
    {
      pid: 'P33',
      datatype: 'wikibase-item',
      labels: { en: 'part of' },
      cardinality: { min: 0, max: 1 },
      allowInlineCreation: true,
      inlineSchema: 'album',
    },
  ],
  impliedStatements: [{ pid: 'P46', subjectRef: 'P33', valueRef: '$self' }],
};

type FakeOverrides = Partial<Pick<WikibaseApiClient, 'getPropertyMetadata' | 'searchEntities' | 'createItem' | 'addClaims'>>;

function fakeWikibase(overrides: FakeOverrides = {}): WikibaseApiClient {
  const base = {
    apiUrl: 'https://wiki.example/w/api.php',
    getPropertyMetadata: vi.fn(async (pid: string): Promise<PropertyMetadata> => ({ pid })),
    searchEntities: vi.fn(async (): Promise<SearchHit[]> => []),
    createItem: vi.fn(async (): Promise<CreatedItem> => ({ id: 'Q999' })),
    addClaims: vi.fn(async (): Promise<void> => undefined),
  };
  return { ...base, ...overrides } as unknown as WikibaseApiClient;
}

function buildApp(wikibase: WikibaseApiClient, authenticated = true): Express {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  if (authenticated) {
    app.use((req, _res, next) => {
      setOAuthSession(req.session, { accessToken: 'at-1', expiresAt: Date.now() + 3_600_000, username: 'JaneDoe' });
      next();
    });
  }
  app.use('/api/items', createItemsRouter(fakeRegistry([personSchema, organizationSchema, albumSchema]), wikibase));
  return app;
}

describe('POST /api/items/preview', () => {
  it('401s without a session', async () => {
    const app = buildApp(fakeWikibase(), false);
    const res = await request(app).post('/api/items/preview').send({ schema: 'person', labels: { en: 'Jane' } });
    expect(res.status).toBe(401);
  });

  it('returns a preview without calling the Wikibase client', async () => {
    const wikibase = fakeWikibase();
    const app = buildApp(wikibase);

    const res = await request(app).post('/api/items/preview').send({ schema: 'person', labels: { en: 'Jane Doe' } });

    expect(res.status).toBe(200);
    expect(res.body.summary).toContain('Jane Doe');
    expect(wikibase.createItem).not.toHaveBeenCalled();
  });

  it('400s on a validation failure with field-level errors', async () => {
    const app = buildApp(fakeWikibase());
    const res = await request(app).post('/api/items/preview').send({ schema: 'person', labels: {} });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
    expect(res.body.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.labels' })]));
  });

  it('400s when no schema id is given', async () => {
    const app = buildApp(fakeWikibase());
    const res = await request(app).post('/api/items/preview').send({ labels: { en: 'Jane' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
  });
});

describe('POST /api/items', () => {
  it('401s without a session', async () => {
    const app = buildApp(fakeWikibase(), false);
    const res = await request(app).post('/api/items').send({ schema: 'person', labels: { en: 'Jane' } });
    expect(res.status).toBe(401);
  });

  it('creates the item via the injected (mocked) WikibaseApiClient and returns the new qid', async () => {
    const createItem = vi.fn(async () => ({ id: 'Q42' }));
    const wikibase = fakeWikibase({ createItem });
    const app = buildApp(wikibase);

    const res = await request(app).post('/api/items').send({ schema: 'person', labels: { en: 'Jane Doe' } });

    expect(res.status).toBe(201);
    expect(res.body.root).toBe('Q42');
    expect(res.body.created).toEqual([{ qid: 'Q42', labels: { en: 'Jane Doe' } }]);
    expect(createItem).toHaveBeenCalledTimes(1);
  });

  it('reports partial failure (already-created qids + the failing node) as a 502', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q-org' })
      .mockRejectedValueOnce(new Error('wiki unreachable'));
    const wikibase = fakeWikibase({ createItem });
    const app = buildApp(wikibase);

    const res = await request(app)
      .post('/api/items')
      .send({
        schema: 'person',
        labels: { en: 'Jane Doe' },
        properties: { P18: [{ create: { labels: { en: 'Bedford Institute of Oceanography' } } }] },
      });

    expect(res.status).toBe(502);
    expect(res.body.error).toBe('creation_failed');
    expect(res.body.created).toEqual([{ qid: 'Q-org', labels: { en: 'Bedford Institute of Oceanography' } }]);
  });

  it('400s on a validation failure before attempting any write', async () => {
    const createItem = vi.fn();
    const wikibase = fakeWikibase({ createItem });
    const app = buildApp(wikibase);

    const res = await request(app).post('/api/items').send({ schema: 'person', labels: {} });

    expect(res.status).toBe(400);
    expect(createItem).not.toHaveBeenCalled();
  });

  it('surfaces impliedStatementErrors in the JSON response alongside created/root', async () => {
    const createItem = vi.fn().mockResolvedValueOnce({ id: 'Q200' }).mockResolvedValueOnce({ id: 'Q100' });
    const addClaims = vi.fn().mockRejectedValueOnce(new Error('wiki unreachable'));
    const wikibase = fakeWikibase({ createItem, addClaims });
    const app = buildApp(wikibase);

    const res = await request(app)
      .post('/api/items')
      .send({
        schema: 'album',
        labels: { en: 'Side B' },
        properties: { P33: [{ create: { labels: { en: 'Greatest Hits' } } }] },
      });

    expect(res.status).toBe(201);
    expect(res.body.root).toBe('Q100');
    expect(res.body.impliedStatementErrors).toEqual([{ pid: 'P46', subjectQid: 'Q200', message: 'wiki unreachable' }]);
  });

  it('omits impliedStatementErrors entirely when there is nothing to report', async () => {
    const createItem = vi.fn(async () => ({ id: 'Q42' }));
    const wikibase = fakeWikibase({ createItem });
    const app = buildApp(wikibase);

    const res = await request(app).post('/api/items').send({ schema: 'person', labels: { en: 'Jane Doe' } });

    expect(res.status).toBe(201);
    expect(res.body.impliedStatementErrors).toBeUndefined();
  });
});
