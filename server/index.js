import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { errorHandler, log } from './lib/http.js';
import { authRouter, loadUser, requireAuth, csrfGuard } from './routes/auth.js';
import { patientsRouter, filesRouter } from './routes/patients.js';
import { templatesRouter, recoverStaleTemplates } from './routes/templates.js';
import { reportsRouter } from './routes/reports.js';
import { clinicalRouter } from './routes/clinical.js';
import { systemRouter } from './routes/system.js';
import { assistantRouter } from './routes/assistant.js';
import { importsRouter } from './routes/imports.js';
import { consolidationRouter } from './routes/consolidation.js';
import { fontsRouter } from './routes/fonts.js';
import { formsRouter } from './routes/forms.js';
import { publicFormsRouter } from './routes/publicForms.js';
import { recoverStaleVersions } from './services/forms/library.js';
import { recoverStaleSources } from './services/consolidation.js';
import { recoverStaleImports } from './services/importer.js';
import { ocrAvailable } from './services/ocr.js';
import { pdfEngineAvailable } from './services/pdf.js';
import { aiInfo } from './ai/provider.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
if (config.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'img-src': ["'self'", 'data:', 'blob:'],
      'style-src': ["'self'", "'unsafe-inline'"],
      'font-src': ["'self'", 'data:'],
      'connect-src': ["'self'"],
      'media-src': ["'self'", 'blob:'],
      'worker-src': ["'self'", 'blob:'],
      'frame-ancestors': ["'none'"],
      'object-src': ["'none'"],
      'upgrade-insecure-requests': config.isProd ? [] : null,
    },
  },
  strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  referrerPolicy: { policy: 'no-referrer' },
}));
app.use((_req, res, next) => { res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()'); next(); });
app.use(express.json({ limit: '6mb' }));
app.use(cookieParser());

app.get('/api/health', async (_req, res) => {
  let db = false;
  try { await pool.query('SELECT 1'); db = true; } catch { db = false; }
  res.status(db ? 200 : 503).json({ ok: db, db, ai: aiInfo().configured, pdf: await pdfCheck(), ocr: await ocrAvailable() });
});

let pdfOk = null;
async function pdfCheck() { if (pdfOk === null) pdfOk = await pdfEngineAvailable(); return pdfOk; }

app.use('/api', rateLimit({ windowMs: 60000, limit: 600, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas requisições em pouco tempo. Aguarde alguns segundos.' } }));
app.use('/api', loadUser, csrfGuard);
app.use('/api/auth', authRouter);
app.use('/api/patients', requireAuth, patientsRouter);
app.use('/api/files', requireAuth, filesRouter);
app.use('/api/templates', requireAuth, templatesRouter);
app.use('/api/reports', requireAuth, consolidationRouter);
app.use('/api/reports', requireAuth, reportsRouter);
app.use('/api/assistant', requireAuth, assistantRouter);
app.use('/api/imports', requireAuth, importsRouter);
app.use('/api/fonts', requireAuth, fontsRouter);
app.use('/api/forms', requireAuth, formsRouter);
app.use('/api/public/f', publicFormsRouter);
app.use('/api', requireAuth, clinicalRouter);
app.use('/api/system', (req, res, next) => (req.path === '/client-errors' ? next() : requireAuth(req, res, next)), systemRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

// Interface (build do Vite)
const dist = path.join(root, '..', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '7d', setHeaders: (res, p) => { if (p.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); } }));
  app.get('*', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.sendFile(path.join(dist, 'index.html')); });
}

app.use(errorHandler);

async function start() {
  await migrate();
  await recoverStaleTemplates();
  await recoverStaleImports();
  await recoverStaleSources();
  await recoverStaleVersions();
  // Limpeza periódica de sessões expiradas.
  setInterval(() => pool.query('DELETE FROM auth_sessions WHERE expires_at < now()').catch(() => {}), 3600000).unref();
  const server = app.listen(config.port, () => log('info', 'server started', { port: config.port, ai: aiInfo() }));
  server.requestTimeout = 0; // geração de relatórios usa streaming longo
  server.headersTimeout = 65000;
  const shutdown = () => { log('info', 'shutting down'); server.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 10000).unref(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

process.on('unhandledRejection', (e) => log('error', 'unhandledRejection', { error: e?.message, stack: e?.stack?.split('\n').slice(0, 5).join(' | ') }));

if (process.env.NO_LISTEN !== '1') start().catch((e) => { console.error(e); process.exit(1); });

export { app, start };
