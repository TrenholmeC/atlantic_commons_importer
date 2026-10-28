import { Router } from 'express';
import { SchemaRegistry } from '../../schema/loadSchemas';
import { createSchemasRouter } from './schemas';

export function createApiRouter(): Router {
  const router = Router();
  const schemaRegistry = new SchemaRegistry();
  router.use('/schemas', createSchemasRouter(schemaRegistry));
  return router;
}
