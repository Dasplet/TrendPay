import 'dotenv/config';
import dns from 'node:dns';
// Algunos entornos de hosting (ej. Railway) no tienen salida IPv6; Node 18+ puede
// resolver hosts externos con la dirección IPv6 primero y fallar con ENETUNREACH.
// Forzamos IPv4 primero para todas las conexiones salientes (SMTP, APIs externas, etc).
dns.setDefaultResultOrder('ipv4first');
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { logger } from './utils/logger';
import { apiLimiter, lecturaLimiter, escrituraLimiter } from './middleware/rateLimiter';
import { errorHandler } from './middleware/errorHandler';
import { iniciarConciliacionKushki } from './utils/kushkiPayments';
import { iniciarConciliacionDatafonos } from './utils/datafonos';
import { iniciarEliminacionDeCuentas } from './utils/eliminarCuentas';
import { iniciarSincronizacionVentas } from './utils/sincronizarVentas';

// Routes
import authRouter      from './routes/auth';
import passkeysRouter from './routes/passkeys';
import walletRouter    from './routes/wallet';
import llavesBrebRouter from './routes/llavesBreb';
import usersRouter     from './routes/users';
import banksRouter     from './routes/banks';
import withdrawalsRouter from './routes/withdrawals';
import adminRouter     from './routes/admin';
import userAuditRouter from './routes/userAudit';
import kushkiRouter    from './routes/kushki';
import datafonosRouter from './routes/datafonos';
import demoRouter from './routes/demo';
import eventosRouter from './routes/eventos';
import { instalarAvisosDeCambios } from './utils/eventos';
import bankAccountsRouter from './routes/bankAccounts';
import vinculacionesRouter from './routes/vinculaciones';
import vinculacionPublicaRouter from './routes/vinculacionPublica';

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['query', 'error'] : ['error'],
});
// Tiempo real: cada escritura relevante en la base de datos avisa a las pantallas conectadas (ver utils/eventos.ts)
instalarAvisosDeCambios(prisma);

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3001', 10);

// ── Security headers ──
app.use(helmet({
  contentSecurityPolicy: process.env.NODE_ENV === 'production',
  crossOriginEmbedderPolicy: false,
}));

// ── CORS ──
const allowedOrigins = (
  process.env.CORS_ORIGIN ||
  'http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001,http://localhost:5500,http://127.0.0.1:5500,null'
)
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

const allowNullOrigin =
  process.env.NODE_ENV !== 'production' ||
  process.env.ALLOW_NULL_ORIGIN === 'true' ||
  allowedOrigins.includes('null');

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (origin === 'null' && allowNullOrigin) return callback(null, true);
    if (process.env.NODE_ENV !== 'production' && allowedOrigins.includes('*')) {
      return callback(null, true);
    }
    if (allowedOrigins.includes(origin)) return callback(null, true);

    logger.warn('CORS bloqueado', { origin, allowedOrigins });
    return callback(new Error(`CORS: origen no permitido — ${origin}`));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Codigo-2FA', 'X-Sesion-Actual'],
  credentials: true,
  maxAge: 86400,
}));

// ── Compression ──
// El canal de tiempo real (/api/eventos) no se comprime: la compresión retendría los avisos hasta llenar un bloque
app.use(compression({ filter: (req, res) => (req.path.startsWith('/api/eventos') ? false : compression.filter(req, res)) }));

// ── Body parsing ──
// El cuerpo original se conserva para verificar la firma de los webhooks de Kushki,
// que se calcula sobre los bytes exactos que enviaron.
app.use(express.json({ limit: '10kb', verify: (req, _res, buf) => { (req as express.Request & { rawBody?: Buffer }).rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, limit: '10kb' }));
app.use(cookieParser());

// ── HTTP logging ──
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined', {
    stream: { write: (msg: string) => logger.http(msg.trim()) },
    skip: (req) => req.path === '/health',
  }));
}

// ── Rate limiting ──
app.use('/api/', apiLimiter);
app.use('/api/', lecturaLimiter);
app.use('/api/', escrituraLimiter);

// ── Trust proxy (Railway/Render) ──
app.set('trust proxy', 1);

// ── API Routes ──
app.use('/api/auth/passkey', passkeysRouter);
app.use('/api/auth',        authRouter);
app.use('/api/wallet',      walletRouter);
app.use('/api/llaves-breb', llavesBrebRouter);
app.use('/api/users',       usersRouter);
app.use('/api/banks',       banksRouter);
app.use('/api/withdrawals', withdrawalsRouter);
app.use('/api/bank-accounts', bankAccountsRouter);
app.use('/api/admin/vinculaciones', vinculacionesRouter);
app.use('/api/vinculacion', vinculacionPublicaRouter);
app.use('/api/admin',       adminRouter);
app.use('/api/user-audit',  userAuditRouter);
app.use('/api/kushki',      kushkiRouter);
app.use('/api/datafonos',   datafonosRouter);
app.use('/api/demo',        demoRouter);
app.use('/api/eventos',     eventosRouter);

// ── Serve frontend static files ──
const publicPath = path.join(__dirname, '../../web/dist');
const fs = require('node:fs');
if (fs.existsSync(publicPath)) {
  app.use(express.static(publicPath));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(publicPath, 'index.html'));
    }
  });
}

// ── Health check ──
app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ok',
      db: 'connected',
      env: process.env.NODE_ENV,
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

// ── 404 ──
app.use((req, res) => {
  res.status(404).json({ ok: false, mensaje: `Ruta ${req.method} ${req.path} no encontrada` });
});

// ── Error handler ──
app.use(errorHandler);

// ── Start ──
async function start() {
  try {
    await prisma.$connect();
    logger.info('✅ PostgreSQL conectado via Prisma');

    app.listen(PORT, '0.0.0.0', () => {
      logger.info(`🚀 TrendPay API corriendo en http://localhost:${PORT}`);
      logger.info(`🏥 Health check: http://localhost:${PORT}/health`);
      iniciarConciliacionKushki();
      iniciarConciliacionDatafonos();
      iniciarEliminacionDeCuentas();
      iniciarSincronizacionVentas();
    });
  } catch (err: any) {
    logger.error('❌ No se pudo iniciar el servidor', { err: err.message, stack: err.stack });
    // process.exit() puede cortar la escritura del log de arriba a medias —
    // stdout/stderr son asíncronos cuando están conectados a un pipe (como
    // en Railway), no a una TTY. Dejamos que el proceso termine solo una
    // vez se vacíe el event loop, con un exit forzado de respaldo por si algo
    // más queda abierto.
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 1000).unref();
  }
}

process.on('SIGTERM', async () => {
  logger.info('SIGTERM recibido — cerrando servidor');
  await prisma.$disconnect();
  process.exit(0);
});

process.on('unhandledRejection', (reason) => {
  logger.error('UnhandledRejection', { reason: String(reason) });
});

process.on('uncaughtException', (err: Error) => {
  logger.error('UncaughtException', { err: err.message });
  process.exit(1);
});

// En tests, supertest maneja el ciclo de vida del server directamente
// contra `app` — no necesitamos (ni queremos) un listen() real en un puerto fijo.
if (process.env.NODE_ENV !== 'test') {
  void start();
}
export default app;
