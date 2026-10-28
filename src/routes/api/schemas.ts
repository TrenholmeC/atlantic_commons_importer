import { Router } from 'express';
import type { SchemaRegistry } from '../../schema/loadSchemas';

export function createSchemasRouter(registry: SchemaRegistry): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(registry.list().map(({ id, label, description }) => ({ id, label, description })));
  });

  router.get('/:id', (req, res) => {
    const schema = registry.get(req.params.id);
    if (!schema) {
      res.status(404).json({ error: 'schema_not_found' });
      return;
    }
    res.json(schema);
  });

  return router;
}
