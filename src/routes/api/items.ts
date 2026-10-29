import { Router } from 'express';
import { requireAuth } from '../../auth/middleware';
import { ResolverValidationError, resolveItem, type RawItemPayload } from '../../resolver/itemResolver';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { WikibaseApiClient } from '../../wikibase/apiClient';
import { createAuthenticatorForRequest, NoWikibaseSessionError } from '../../wikibase/authenticatorFactory';

function extractSchemaAndPayload(body: unknown): { schemaId?: string; payload: RawItemPayload } {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const { schema, ...rest } = record;
  return { schemaId: typeof schema === 'string' ? schema : undefined, payload: rest as RawItemPayload };
}

/**
 * `POST /api/items` and `POST /api/items/preview` (DESIGN.md §6/§8), wired
 * additively into src/routes/api/index.ts. Both require an authenticated
 * session (`requireAuth`) — preview doesn't write anything, but DESIGN.md
 * §8 scopes the "no auth required" exemption to schema listing only.
 */
export function createItemsRouter(schemas: SchemaRegistry, wikibase: WikibaseApiClient): Router {
  const router = Router();

  router.post('/preview', requireAuth, async (req, res) => {
    const { schemaId, payload } = extractSchemaAndPayload(req.body);
    if (!schemaId) {
      res.status(400).json({ error: 'validation_failed', fields: [{ path: '$.schema', message: 'A "schema" id is required.' }] });
      return;
    }

    try {
      const result = await resolveItem({ schemas, wikibase }, { schemaId, payload }, { dryRun: true });
      res.json({
        summary: result.summary,
        nodes: result.nodes,
        ...(result.impliedStatementsOnExistingItems ? { impliedStatementsOnExistingItems: result.impliedStatementsOnExistingItems } : {}),
      });
    } catch (err) {
      if (err instanceof ResolverValidationError) {
        res.status(400).json({ error: 'validation_failed', fields: err.fields });
        return;
      }
      res.status(500).json({ error: 'internal_error', message: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/', requireAuth, async (req, res) => {
    const { schemaId, payload } = extractSchemaAndPayload(req.body);
    if (!schemaId) {
      res.status(400).json({ error: 'validation_failed', fields: [{ path: '$.schema', message: 'A "schema" id is required.' }] });
      return;
    }

    let auth;
    try {
      auth = createAuthenticatorForRequest(req, wikibase.apiUrl);
    } catch (err) {
      if (err instanceof NoWikibaseSessionError) {
        res.status(401).json({ error: 'authentication_required', message: err.message });
        return;
      }
      throw err;
    }

    try {
      const result = await resolveItem(
        { schemas, wikibase },
        { schemaId, payload },
        { dryRun: false, auth, summary: 'via atlanticcommons-importer' },
      );

      if (result.error) {
        res.status(502).json({
          error: 'creation_failed',
          message: result.error.message,
          created: result.created.map(({ qid, labels }) => ({ qid, labels })),
        });
        return;
      }

      res.status(201).json({
        created: result.created.map(({ qid, labels }) => ({ qid, labels })),
        root: result.root,
        ...(result.impliedStatementErrors ? { impliedStatementErrors: result.impliedStatementErrors } : {}),
      });
    } catch (err) {
      if (err instanceof ResolverValidationError) {
        res.status(400).json({ error: 'validation_failed', fields: err.fields });
        return;
      }
      res.status(500).json({ error: 'internal_error', message: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
