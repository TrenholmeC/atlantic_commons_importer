import path from 'node:path';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createFormRouter } from '../src/routes/web/formRoutes';
import { SchemaRegistry } from '../src/schema/loadSchemas';

/**
 * Integration tests for the schema-driven web form (DESIGN.md §9).
 *
 * These build a small standalone Express app (session + the form router)
 * rather than using `createApp()` from src/app.ts, because `POST
 * /api/items` is being built concurrently in a separate worktree/branch
 * and does not exist in this one yet. Per the task brief, we mount a tiny
 * fake `/api/items` handler here, in the test only, purely to capture
 * what the form's no-JS fallback POSTs and assert on its shape — this is
 * not a reimplementation of the real route.
 */
function buildTestApp(schemaDir?: string) {
  const registry = new SchemaRegistry(schemaDir);
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(
    session({
      secret: 'test-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true },
    }),
  );

  let capturedPayload: unknown;
  app.post('/api/items', (req, res) => {
    capturedPayload = req.body;
    res.status(201).json({ created: [{ qid: 'Q999', labels: req.body.labels }], root: 'Q999' });
  });

  app.use('/', createFormRouter(registry));

  return { app, getCapturedPayload: () => capturedPayload };
}

function extractCsrfToken(html: string): string {
  const match = html.match(/name="_csrf" value="([0-9a-f]+)"/);
  if (!match) throw new Error('Could not find CSRF token in rendered form.');
  return match[1];
}

describe('web form routes', () => {
  it('lists registered schemas on GET /', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Song');
    expect(res.text).toContain('/items/new/song');
  });

  it("renders a schema's own bilingual label/description in the chosen language on GET /, with both languages embedded for client-side swapping", async () => {
    const { app } = buildTestApp();

    const resEn = await request(app).get('/').set('Accept-Language', 'en');
    expect(resEn.text).toMatch(/data-label-en="Song" data-label-fr-ca="Chanson">Song<\/strong>/);
    expect(resEn.text).toMatch(/data-label-en="A stand alone song[^"]*" data-label-fr-ca="Une chanson autonome[^"]*">A stand alone song/);

    const resFr = await request(app).get('/').set('Accept-Language', 'fr-CA');
    expect(resFr.text).toMatch(/data-label-en="Song" data-label-fr-ca="Chanson">Chanson<\/strong>/);
    expect(resFr.text).toMatch(/data-label-en="A stand alone song[^"]*" data-label-fr-ca="Une chanson autonome[^"]*">Une chanson autonome/);
  });

  it('defaults to English chrome text with no Accept-Language header', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    expect(res.text).toContain('<html lang="en">');
    // "Labels</legend>"/"performer</span>" can only come from the actual
    // rendered text node, unlike a bare substring check — the full
    // bilingual dictionary (both "Labels" and "Libellés", "performer" and
    // "interprète") is always embedded in window.__I18N__ and the
    // data-label-* attributes for client-side swapping, so a plain
    // toContain/not.toContain on those words alone would be meaningless.
    expect(res.text).toContain('Labels</legend>');
    expect(res.text).not.toContain('Libellés</legend>');
    expect(res.text).toMatch(/data-label-fr-ca="interprète">performer<\/span>/);
  });

  it('picks the initial render language from the Accept-Language header', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song').set('Accept-Language', 'fr-CA,fr;q=0.9,en;q=0.8');
    expect(res.text).toContain('<html lang="fr-ca">');
    expect(res.text).toContain('Libellés</legend>');
    expect(res.text).not.toContain('Labels</legend>');
    expect(res.text).toContain('Créer l&#39;élément');
    expect(res.text).toMatch(/data-label-fr-ca="interprète">interprète<\/span>/);
  });

  it("renders the create-item form's title/heading/hint from the schema's own bilingual label/description, with the full bilingual object embedded for client-side language switching", async () => {
    const { app } = buildTestApp();

    const resEn = await request(app).get('/items/new/song').set('Accept-Language', 'en');
    expect(resEn.text).toContain('Create Song — Atlantic Commons Item Importer');
    expect(resEn.text).toContain('Create a new &quot;Song&quot; item');
    expect(resEn.text).toMatch(/<p class="hint" data-label-en="A stand alone song[^"]*" data-label-fr-ca="Une chanson autonome[^"]*">A stand alone song/);
    // Both languages travel in data-i18n-vars (not just the one rendered),
    // so public/js/lang-switch.js can re-interpolate "{schema}" itself on
    // a client-side switch without a server round trip.
    expect(resEn.text).toContain('data-i18n-vars="{&quot;schema&quot;:{&quot;en&quot;:&quot;Song&quot;,&quot;fr-ca&quot;:&quot;Chanson&quot;}}"');

    const resFr = await request(app).get('/items/new/song').set('Accept-Language', 'fr-CA');
    expect(resFr.text).toContain('Créer Chanson — Importateur d&#39;éléments Atlantic Commons');
    expect(resFr.text).toContain('Créer un nouvel élément « Chanson »');
    expect(resFr.text).toMatch(/<p class="hint" data-label-en="A stand alone song[^"]*" data-label-fr-ca="Une chanson autonome[^"]*">Une chanson autonome/);
  });

  it('ignores a ?lang query param now that the switch lives in localStorage, not the URL', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song?lang=fr-ca');
    expect(res.text).toContain('<html lang="en">');
  });

  it('embeds the bilingual dictionary and a button-based switcher for the client script', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    // The static chrome dictionary, for the client script to re-apply.
    expect(res.text).toContain('window.__I18N__');
    expect(res.text).toMatch(/"createItemButton":\s*{\s*"en":\s*"Create item"/);
    expect(res.text).toContain('data-lang="en"');
    expect(res.text).toContain('data-lang="fr-ca"');
    expect(res.text).toContain('/js/lang-switch.js');
    // Each property's own bilingual label is embedded separately, for the
    // same client script to swap without needing a server round trip.
    expect(res.text).toContain('data-label-en="performer"');
    expect(res.text).toContain('data-label-fr-ca="interprète"');
  });

  it('renders the form for a known schema with a single input for max=1 properties', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    expect(res.status).toBe(200);
    expect(res.text).toContain('name="_csrf"');
    expect(res.text).toContain('P33');
    expect(res.text).toContain('P26');
    expect(res.text).toContain('P35');
    // P33/P26 have cardinality.max === 1: no repeat-group/template for them.
    expect(res.text).not.toMatch(/repeat-group" data-pid="P33"/);
    expect(res.text).not.toMatch(/repeat-group" data-pid="P26"/);
  });

  it('renders a nested qualifier fieldset for a non-repeatable, qualified property', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    // P33 (part of) declares the P34 (series ordinal) qualifier. The main
    // value switches to the indexed [0][value] naming once a property has
    // qualifiers, so its { value, qualifiers } wrapper can be reconstructed.
    expect(res.text).toContain('name="properties[P33][0][value]"');
    expect(res.text).toMatch(/<fieldset class="qualifiers">/);
    expect(res.text).toMatch(/data-i18n="qualifiersLegend"/);
    // P34 itself is non-repeatable (cardinality { min: 1, max: 1 }), so it
    // renders a single value-row with no nested repeat-group/template.
    expect(res.text).not.toMatch(/repeat-group" data-pid="P33-q-P34"/);
    expect(res.text).toContain('name="properties[P33][0][qualifiers][P34][]"');
  });

  it('does not render qualifier UI for an unqualified property (P26, P35)', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    expect(res.text).toContain('name="properties[P26][]"');
    expect(res.text).toContain('name="properties[P35][]"');
  });

  it('renders a repeating group (template + add button) for a max=null property', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    expect(res.text).toMatch(/repeat-group" data-pid="P35"/);
    expect(res.text).toMatch(/<template data-pid="P35">/);
    expect(res.text).toMatch(/add-value-btn" data-pid="P35"/);
  });

  it('pre-renders exactly one empty slot for an optional repeatable property (cardinality.min === 0)', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    // P35 (YouTube video ID) has cardinality { min: 0, max: null }. One of
    // these inputs lives inside the <template>, the rest are pre-rendered
    // slots — regression test for a bug where optional repeatable fields
    // always got padded to 2 pre-rendered slots.
    const inputs = res.text.match(/name="properties\[P35\]\[\]"/g) ?? [];
    expect(inputs).toHaveLength(2);
  });

  it('falls back to a plain text input, with a hint, for a datatype with no registered parser', async () => {
    const { app } = buildTestApp(path.join(__dirname, 'fixtures', 'unimplemented-datatype'));
    const res = await request(app).get('/items/new/widget');
    expect(res.status).toBe(200);
    // The full bilingual dictionary (including this string) is always
    // embedded in window.__I18N__ for client-side swapping, so check for
    // the actual rendered hint element, not just substring presence.
    expect(res.text).toMatch(/<span data-i18n="noParserHint">/);
  });

  it('does not show the "no dedicated parser" hint for datatypes that do have one', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/song');
    // P33/P26 are wikibase-item and P35 is external-id — both have real
    // parsers now, so neither should trigger the fallback hint (regression
    // test: formInputType alone can't tell "real text input" apart from
    // "fell back to text", since external-id's real parser is also 'text').
    // Same caveat as above: the hint string itself is always embedded in
    // window.__I18N__, so assert on the rendered element's absence.
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(/<span data-i18n="noParserHint">/);
  });

  it('404s for an unknown schema id', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/items/new/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('rejects a POST with a missing or invalid CSRF token', async () => {
    const { app } = buildTestApp();
    const agent = request.agent(app);
    await agent.get('/items/new/song'); // establish a session
    const res = await agent
      .post('/items/new/song')
      .type('form')
      .send({ 'labels[en]': 'Example Song', 'properties[P33][]': 'Q100', 'properties[P26][]': 'Q200' });
    expect(res.status).toBe(403);
  });

  it('builds the documented JSON payload shape and forwards it to /api/items on a no-JS POST', async () => {
    const { app, getCapturedPayload } = buildTestApp();
    const agent = request.agent(app);

    const getRes = await agent.get('/items/new/song');
    const csrfToken = extractCsrfToken(getRes.text);

    const postRes = await agent.post('/items/new/song').type('form').send({
      _csrf: csrfToken,
      'labels[en]': 'Example Song',
      'labels[fr-ca]': 'Chanson Exemple',
      'descriptions[en]': 'a song',
      'properties[P33][]': 'Q100',
      'properties[P26][]': 'Q200',
      'properties[P35][]': ['abc123', ''],
    });

    expect(postRes.status).toBe(201);
    expect(getCapturedPayload()).toEqual({
      schema: 'song',
      labels: { en: 'Example Song', 'fr-ca': 'Chanson Exemple' },
      descriptions: { en: 'a song' },
      properties: {
        P33: ['Q100'],
        P26: ['Q200'],
        P35: ['abc123'],
      },
    });
  });

  it('builds a { value, qualifiers } wrapper for a qualified property on a no-JS POST', async () => {
    const { app, getCapturedPayload } = buildTestApp();
    const agent = request.agent(app);

    const getRes = await agent.get('/items/new/song');
    const csrfToken = extractCsrfToken(getRes.text);

    const postRes = await agent.post('/items/new/song').type('form').send({
      _csrf: csrfToken,
      'labels[en]': 'Example Song',
      'properties[P33][0][value]': 'Q100',
      'properties[P33][0][qualifiers][P34][]': ['Q200', 'Q201'],
      'properties[P26][]': 'Q300',
    });

    expect(postRes.status).toBe(201);
    const payload = getCapturedPayload() as { properties: Record<string, unknown> };
    expect(payload.properties.P33).toEqual([{ value: 'Q100', qualifiers: { P34: ['Q200', 'Q201'] } }]);
    expect(payload.properties.P26).toEqual(['Q300']);
  });

  it('collapses a qualified value to a bare value when every qualifier slot is left blank', async () => {
    const { app, getCapturedPayload } = buildTestApp();
    const agent = request.agent(app);

    const getRes = await agent.get('/items/new/song');
    const csrfToken = extractCsrfToken(getRes.text);

    const postRes = await agent.post('/items/new/song').type('form').send({
      _csrf: csrfToken,
      'labels[en]': 'Example Song',
      'properties[P33][0][value]': 'Q100',
      'properties[P33][0][qualifiers][P34][]': '',
      'properties[P26][]': 'Q300',
    });

    expect(postRes.status).toBe(201);
    const payload = getCapturedPayload() as { properties: Record<string, unknown> };
    expect(payload.properties.P33).toEqual(['Q100']);
  });

  it('drops a qualified value entirely when its main value is left blank', async () => {
    const { app, getCapturedPayload } = buildTestApp();
    const agent = request.agent(app);

    const getRes = await agent.get('/items/new/song');
    const csrfToken = extractCsrfToken(getRes.text);

    const postRes = await agent.post('/items/new/song').type('form').send({
      _csrf: csrfToken,
      'labels[en]': 'Example Song',
      'properties[P33][0][value]': '',
      'properties[P33][0][qualifiers][P34][]': 'Q200',
      'properties[P26][]': 'Q300',
    });

    expect(postRes.status).toBe(201);
    const payload = getCapturedPayload() as { properties: Record<string, unknown> };
    expect(payload.properties.P33).toEqual([]);
  });

  it('renders a 502-flavored result page if /api/items is unreachable rather than crashing', async () => {
    // A separate app with no /api/items handler mounted at all, simulating
    // the other module's route not existing yet in this worktree.
    const registry = new SchemaRegistry();
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
    app.use('/', createFormRouter(registry));

    const agent = request.agent(app);
    const getRes = await agent.get('/items/new/song');
    const csrfToken = extractCsrfToken(getRes.text);

    const postRes = await agent.post('/items/new/song').type('form').send({
      _csrf: csrfToken,
      'labels[en]': 'Example Song',
      'properties[P33][]': 'Q100',
      'properties[P26][]': 'Q200',
    });

    // /api/items doesn't exist on this app -> underlying fetch gets a 404,
    // which the form router relays faithfully (not a crash, not a 5xx it
    // invented itself).
    expect(postRes.status).toBe(404);
    expect(postRes.text).toContain('Submission failed');
  });

  describe('inline item creation (album "has part" -> inline song)', () => {
    it('renders the existing/create-new toggle, a nested song sub-form, and the row\'s own qualifier', async () => {
      const { app } = buildTestApp();
      const res = await request(app).get('/items/new/album');

      expect(res.status).toBe(200);
      // The toggle itself, defaulting to "existing item".
      expect(res.text).toContain('name="inline-toggle-P32-0" value="existing" checked');
      expect(res.text).toContain('name="inline-toggle-P32-0" value="create"');
      expect(res.text).toContain('name="properties[P32][0][value]"');
      // The nested song sub-form, capped at one level (its own "part of"
      // never gets its own inline-create toggle, just a plain input) —
      // minus "part of" (P33) and "performer" (P26), both of which album's
      // own impliedStatements (docs/schema-format.md) already set
      // automatically on every song created this way (P33 pointing back at
      // the album, P26 copied from the album's own performer), so neither
      // is shown as an editable field.
      expect(res.text).toContain('data-role="inline-create-form"');
      expect(res.text).toContain('name="properties[P32][0][create][labels][en]"');
      expect(res.text).not.toContain('name="properties[P32][0][create][properties][P33]');
      expect(res.text).not.toContain('name="properties[P32][0][create][properties][P26]');
      expect(res.text).not.toContain('inline-toggle-P32-0-create');
      // The nested song's own "YouTube video ID" (P35) is unaffected —
      // nothing implies it.
      expect(res.text).toContain('name="properties[P32][0][create][properties][P35][]"');
      // The outer "has part" row's own qualifier (series ordinal).
      expect(res.text).toContain('name="properties[P32][0][qualifiers][P34][]"');
    });

    it('is repeatable: pre-renders one row with a growable template carrying the same toggle/qualifier markup', async () => {
      const { app } = buildTestApp();
      const res = await request(app).get('/items/new/album');

      expect(res.text).toMatch(/repeat-group" data-pid="P32" data-next-index="1"/);
      expect(res.text).toMatch(/<template data-pid="P32">/);
      // The template uses the clone-time placeholder, not a real index.
      expect(res.text).toContain('name="inline-toggle-P32-__IDX__"');
      expect(res.text).toContain('name="properties[P32][__IDX__][value]"');
      expect(res.text).toContain('name="properties[P32][__IDX__][qualifiers][P34][]"');
    });

    it('builds a { create: {...} } value when the inline-create sub-form has a label, on a no-JS POST', async () => {
      const { app, getCapturedPayload } = buildTestApp();
      const agent = request.agent(app);

      const getRes = await agent.get('/items/new/album');
      const csrfToken = extractCsrfToken(getRes.text);

      const postRes = await agent.post('/items/new/album').type('form').send({
        _csrf: csrfToken,
        'labels[en]': 'Example Album',
        'properties[P26][]': 'Q1',
        'properties[P32][0][value]': '',
        'properties[P32][0][create][labels][en]': 'New Song',
        'properties[P32][0][create][properties][P35][]': 'abc123',
        'properties[P32][0][qualifiers][P34][]': '1',
      });

      expect(postRes.status).toBe(201);
      const payload = getCapturedPayload() as { properties: Record<string, unknown> };
      // No "part of" (P33) or "performer" (P26) here — the rendered form
      // never offers either (see the rendering test above), since album's
      // own impliedStatements sets both automatically once the song is
      // actually created.
      expect(payload.properties.P32).toEqual([
        {
          value: { create: { labels: { en: 'New Song' }, properties: { P35: ['abc123'] } } },
          qualifiers: { P34: ['1'] },
        },
      ]);
    });

    it('falls back to the plain existing-item value when the inline-create sub-form has no label', async () => {
      const { app, getCapturedPayload } = buildTestApp();
      const agent = request.agent(app);

      const getRes = await agent.get('/items/new/album');
      const csrfToken = extractCsrfToken(getRes.text);

      const postRes = await agent.post('/items/new/album').type('form').send({
        _csrf: csrfToken,
        'labels[en]': 'Example Album',
        'properties[P26][]': 'Q1',
        'properties[P32][0][value]': 'Q500',
        'properties[P32][0][create][labels][en]': '',
        'properties[P32][0][qualifiers][P34][]': '3',
      });

      expect(postRes.status).toBe(201);
      const payload = getCapturedPayload() as { properties: Record<string, unknown> };
      expect(payload.properties.P32).toEqual([{ value: 'Q500', qualifiers: { P34: ['3'] } }]);
    });
  });
});
