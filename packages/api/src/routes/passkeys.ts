import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { AuthenticatorTransportFuture } from '@simplewebauthn/types';
import { prisma } from '../index';
import { authenticate } from '../middleware/auth';
import { authLimiter } from '../middleware/rateLimiter';
import { INCLUDE_BILLETERA } from '../utils/cuentas';
import { logger } from '../utils/logger';
import { completeLogin, checkAccountBlocked, soloCuentaPrincipal } from './auth';

// Huella o rostro para entrar a la cuenta (WebAuthn / passkeys). La llave privada se queda en el teléfono; el servidor solo guarda la pública.
// Disponible para la cuenta principal (no para las tiendas ni para el administrador, que siguen con PIN). Como la huella o el rostro
// ya verifican a la persona en el dispositivo, este ingreso no pide además el código del correo.
const router = Router();

const RP_NAME = 'TrendPay';
const MAX_PASSKEYS = 5;
const DESAFIO_MS = 5 * 60 * 1000;

// El dominio de la página (RP ID) y su origen salen de la petición, pero solo si está en la lista de orígenes permitidos (CORS_ORIGIN).
function origenPermitido(req: Request): { origin: string; rpID: string } | null {
  const lista = (process.env.CORS_ORIGIN || 'http://localhost:3000,http://127.0.0.1:3000').split(',').map((o) => o.trim()).filter(Boolean);
  const origin = process.env.WEBAUTHN_ORIGIN || (typeof req.headers.origin === 'string' ? req.headers.origin : '');
  if (!origin || (!process.env.WEBAUTHN_ORIGIN && !lista.includes(origin))) return null;
  try {
    return { origin, rpID: process.env.WEBAUTHN_RP_ID || new URL(origin).hostname };
  } catch { return null; }
}

// El desafío viaja firmado en un token corto (sin guardar nada en el servidor): sirve una sola vez para ese propósito
function firmarDesafio(challenge: string, proposito: 'registro' | 'login', userId?: string) {
  return jwt.sign({ ch: challenge, p: proposito, u: userId }, process.env.JWT_SECRET!, { expiresIn: Math.floor(DESAFIO_MS / 1000) });
}
function leerDesafio(token: unknown, proposito: 'registro' | 'login', userId?: string): string | null {
  try {
    const d = jwt.verify(String(token), process.env.JWT_SECRET!) as { ch: string; p: string; u?: string };
    if (d.p !== proposito || (userId && d.u !== userId)) return null;
    return d.ch;
  } catch { return null; }
}

const respuestaSchema = z.object({ respuesta: z.any(), desafio: z.string().min(10), nombre: z.string().trim().max(40).optional() });

// ── Lista de huellas/rostros registrados ──
router.get('/', authenticate, soloCuentaPrincipal, async (req: Request, res: Response) => {
  const lista = await prisma.passkeyCredencial.findMany({ where: { userId: req.user!.id }, orderBy: { creadoAt: 'asc' }, select: { id: true, nombre: true, creadoAt: true, ultimoUsoAt: true } });
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { rol: true } });
  res.json({ ok: true, disponible: u?.rol !== 'admin', credenciales: lista, maximo: MAX_PASSKEYS });
});

// ── Registrar este dispositivo ──
router.post('/registro/opciones', authenticate, soloCuentaPrincipal, authLimiter, async (req: Request, res: Response) => {
  try {
    const sitio = origenPermitido(req);
    if (!sitio) return res.status(400).json({ ok: false, mensaje: 'No se pudo verificar el sitio desde el que se hace la solicitud' });
    const user = await prisma.user.findUnique({ where: { id: req.user!.id }, include: { passkeys: true } });
    if (!user || user.rol === 'admin') return res.status(403).json({ ok: false, mensaje: 'La biometría no está disponible para esta cuenta' });
    if (user.passkeys.length >= MAX_PASSKEYS) return res.status(400).json({ ok: false, mensaje: `Ya registraste el máximo de ${MAX_PASSKEYS} dispositivos. Quita uno para agregar otro.` });

    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: sitio.rpID,
      userID: new TextEncoder().encode(user.id),
      userName: user.cedula,
      userDisplayName: user.nombre,
      attestationType: 'none',
      excludeCredentials: user.passkeys.map((p) => ({ id: p.credentialId })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform' },
    });
    res.json({ ok: true, options, desafio: firmarDesafio(options.challenge, 'registro', user.id) });
  } catch (err: any) {
    logger.error('Error preparando el registro de biometría', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'No se pudo iniciar el registro' });
  }
});

router.post('/registro/verificar', authenticate, soloCuentaPrincipal, authLimiter, async (req: Request, res: Response) => {
  const parse = respuestaSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos inválidos' });
  try {
    const sitio = origenPermitido(req);
    const challenge = leerDesafio(parse.data.desafio, 'registro', req.user!.id);
    if (!sitio || !challenge) return res.status(400).json({ ok: false, mensaje: 'La solicitud venció. Intenta de nuevo.' });

    const v = await verifyRegistrationResponse({
      response: parse.data.respuesta, expectedChallenge: challenge, expectedOrigin: sitio.origin, expectedRPID: sitio.rpID, requireUserVerification: true,
    });
    if (!v.verified || !v.registrationInfo) return res.status(400).json({ ok: false, mensaje: 'No se pudo verificar la huella o el rostro' });

    const { credentialID, credentialPublicKey, counter } = v.registrationInfo;
    const transportes = (parse.data.respuesta?.response?.transports as AuthenticatorTransportFuture[] | undefined)?.join(',') ?? null;
    const total = await prisma.passkeyCredencial.count({ where: { userId: req.user!.id } });
    if (total >= MAX_PASSKEYS) return res.status(400).json({ ok: false, mensaje: `Ya registraste el máximo de ${MAX_PASSKEYS} dispositivos.` });

    const creada = await prisma.passkeyCredencial.create({
      data: { userId: req.user!.id, credentialId: credentialID, publicKey: Buffer.from(credentialPublicKey), contador: counter, transportes, nombre: parse.data.nombre || null },
      select: { id: true, nombre: true, creadoAt: true },
    });
    logger.info('Biometría registrada', { userId: req.user!.id });
    res.json({ ok: true, mensaje: 'Listo: ya puedes entrar con tu huella o rostro', credencial: creada });
  } catch (err: any) {
    logger.warn('No se pudo registrar la biometría', { err: err.message, userId: req.user?.id });
    res.status(400).json({ ok: false, mensaje: 'No se pudo registrar este dispositivo' });
  }
});

router.delete('/:id', authenticate, soloCuentaPrincipal, async (req: Request, res: Response) => {
  const r = await prisma.passkeyCredencial.deleteMany({ where: { id: req.params.id, userId: req.user!.id } });
  if (r.count === 0) return res.status(404).json({ ok: false, mensaje: 'No se encontró ese dispositivo' });
  res.json({ ok: true, mensaje: 'Dispositivo quitado' });
});

// ── Entrar con huella o rostro (sin escribir cédula ni PIN) ──
router.post('/login/opciones', authLimiter, async (req: Request, res: Response) => {
  try {
    const sitio = origenPermitido(req);
    if (!sitio) return res.status(400).json({ ok: false, mensaje: 'No se pudo verificar el sitio desde el que se hace la solicitud' });
    const options = await generateAuthenticationOptions({ rpID: sitio.rpID, userVerification: 'required' });
    res.json({ ok: true, options, desafio: firmarDesafio(options.challenge, 'login') });
  } catch (err: any) {
    logger.error('Error preparando el ingreso con biometría', { err: err.message });
    res.status(500).json({ ok: false, mensaje: 'No se pudo iniciar el ingreso' });
  }
});

router.post('/login/verificar', authLimiter, async (req: Request, res: Response) => {
  const parse = respuestaSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos inválidos' });
  const falla = (mensaje = 'No se pudo entrar con huella o rostro. Usa tu cédula y tu PIN.') => res.status(401).json({ ok: false, mensaje });
  try {
    const sitio = origenPermitido(req);
    const challenge = leerDesafio(parse.data.desafio, 'login');
    const credencialId = parse.data.respuesta?.id;
    if (!sitio || !challenge || typeof credencialId !== 'string') return falla('La solicitud venció. Intenta de nuevo.');

    const cred = await prisma.passkeyCredencial.findUnique({ where: { credentialId: credencialId }, include: { user: { include: INCLUDE_BILLETERA } } });
    if (!cred) return falla();
    const user = cred.user;
    if (user.rol === 'admin' || user.cuentaPadreId) return falla();
    const bloqueo = checkAccountBlocked(user);
    if (bloqueo) return res.status(423).json({ ok: false, mensaje: bloqueo });

    const v = await verifyAuthenticationResponse({
      response: parse.data.respuesta, expectedChallenge: challenge, expectedOrigin: sitio.origin, expectedRPID: sitio.rpID, requireUserVerification: true,
      authenticator: { credentialID: cred.credentialId, credentialPublicKey: new Uint8Array(cred.publicKey), counter: cred.contador },
    });
    if (!v.verified) return falla();

    await prisma.passkeyCredencial.update({ where: { id: cred.id }, data: { contador: v.authenticationInfo.newCounter, ultimoUsoAt: new Date() } });
    await prisma.user.update({ where: { id: user.id }, data: { intentosPin: 0, bloqueado: false, bloqueadoHasta: null, ultimoLogin: new Date() } });
    await completeLogin(req, res, user);
  } catch (err: any) {
    logger.warn('Ingreso con biometría rechazado', { err: err.message });
    falla();
  }
});

export default router;
