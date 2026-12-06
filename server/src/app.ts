import { existsSync } from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { aiProviderInfo } from './ai';
import { config } from './config';
import { csrfGuard, errorHandler, HttpError, requireAuth } from './http/errors';
import { assessmentsRouter } from './http/routes/assessments';
import { studentsRouter } from './http/routes/students';
import { authRouter } from './http/routes/auth';
import { htrRouter } from './http/routes/htr';
import { evaluationsRouter, overviewRouter, submissionsRouter } from './http/routes/review';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  if (config.isProd) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // pdf.js renders in a web worker created from a blob URL.
          workerSrc: ["'self'", 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  api.use(csrfGuard);
  api.get('/health', (_req, res) => {
    const ai = aiProviderInfo();
    res.json({ status: 'ok', aiProvider: ai.name, aiIsMock: ai.isMock, aiConfigured: ai.configured, time: new Date().toISOString() });
  });
  api.use('/auth', authRouter);
  // Everything below requires a signed-in teacher; each router also scopes queries to that teacher.
  api.use(requireAuth);
  api.use('/assessments', assessmentsRouter);
  api.use('/submissions', submissionsRouter);
  api.use('/evaluations', evaluationsRouter);
  api.use('/htr', htrRouter);
  api.use('/students', studentsRouter);
  api.use('/', overviewRouter);
  api.use(() => {
    throw new HttpError(404, 'NOT_FOUND', 'Unknown API route');
  });
  app.use('/api', api);

  // In production the API also serves the built React app, so there is one origin and no cross-site cookies.
  const indexHtml = path.join(config.paths.clientDist, 'index.html');
  if (config.isProd && existsSync(indexHtml)) {
    app.use(express.static(config.paths.clientDist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(indexHtml));
  }

  app.use(errorHandler);
  return app;
}
