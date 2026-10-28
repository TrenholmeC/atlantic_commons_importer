import path from 'node:path';
import express, { type Express } from 'express';
import session from 'express-session';
import { config } from './config';
import { createApiRouter } from './routes/api';
import { createFormRouter } from './routes/web/formRoutes';
import { SchemaRegistry } from './schema/loadSchemas';
import { createAuthRouter } from './routes/auth';

export function createApp(): Express {
  const app = express();

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(
    session({
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
      },
    }),
  );

  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api', createApiRouter());
  app.use('/auth', createAuthRouter());

  app.use(express.static(path.join(__dirname, '../public')));
  app.use('/', createFormRouter(new SchemaRegistry()));

  return app;
}
