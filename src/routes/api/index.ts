import { Router } from 'express';
import { SchemaRegistry } from '../../schema/loadSchemas';
import { WikibaseApiClient } from '../../wikibase/apiClient';
import { meHandler } from '../auth';
import { createSchemasRouter } from './schemas';
import { createItemsRouter } from './items';

export function createApiRouter(): Router {
  const router = Router();
  const schemaRegistry = new SchemaRegistry();
  const wikibase = new WikibaseApiClient();
  router.use('/schemas', createSchemasRouter(schemaRegistry));
  router.use('/items', createItemsRouter(schemaRegistry, wikibase));
  router.get('/me', meHandler);
  return router;
}
