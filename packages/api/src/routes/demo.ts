import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate, requireAdmin } from '../middleware/auth';
import { walletLimiter } from '../middleware/rateLimiter';
import { conCuenta } from '../utils/cuentas';
import { crearCuentaDemo, reiniciarCuentaDemo, eliminarCuentaDemo, listarCuentasDemo, ErrorDemo } from '../utils/demo';
import { prisma } from '../index';
import { logger } from '../utils/logger';

// ══ Cuenta demo ══
// POST /api/demo/reiniciar                    → la empresa demo vuelve a su historial de ejemplo (la pide la propia cuenta demo)
// GET  /api/demo/admin                        → empresas demo (administrador)
// POST /api/demo/admin  { cedula, nombre, pin } → crea una empresa demo con una tienda (administrador)
// POST /api/demo/admin/:id/reiniciar          → reinicia una empresa demo (administrador)
// DELETE /api/demo/admin/:id                  → borra una empresa demo con todo lo suyo (administrador)
const router = Router();

const responderError = (res: Response, err: any, accion: string) => {
  if (err instanceof ErrorDemo) return res.status(err.status).json({ ok: false, mensaje: err.message });
  logger.error(`Error ${accion} la cuenta demo`, { err: err.message });
  res.status(500).json({ ok: false, mensaje: `No se pudo ${accion} la cuenta demo` });
};

router.post('/reiniciar', authenticate, walletLimiter, conCuenta(), async (req: Request, res: Response) => {
  const cuenta = req.cuenta!;
  if (!cuenta.esDemo) return res.status(403).json({ ok: false, mensaje: 'Solo una cuenta demo se puede reiniciar' });
  if (cuenta.esSubcuenta) return res.status(403).json({ ok: false, mensaje: 'Solo la cuenta principal de la demo puede reiniciarla' });
  try {
    await reiniciarCuentaDemo(cuenta.titularId);
    res.json({ ok: true, mensaje: 'La cuenta demo volvió a su historial de ejemplo' });
  } catch (err: any) { responderError(res, err, 'reiniciar'); }
});

router.get('/admin', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  res.json({ ok: true, cuentas: await listarCuentasDemo() });
});

const crearSchema = z.object({
  cedula: z.string().regex(/^\d{6,18}$/, 'La cédula debe tener entre 6 y 18 dígitos'),
  nombre: z.string().trim().min(3, 'Escribe el nombre de la empresa').max(120),
  pin: z.string().regex(/^\d{4}$/, 'El PIN debe tener 4 dígitos'),
});

router.post('/admin', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = crearSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: parse.error.errors[0].message });
  try {
    const { titularId } = await crearCuentaDemo(parse.data);
    await prisma.auditLog.create({
      data: { userId: req.user!.id, accion: 'CREAR_CUENTA_DEMO', tabla: 'users', registroId: titularId, ip: req.ip, datos: { cedula: parse.data.cedula, nombre: parse.data.nombre } },
    }).catch(() => {});
    res.status(201).json({ ok: true, mensaje: 'Cuenta demo creada', cuentas: await listarCuentasDemo() });
  } catch (err: any) { responderError(res, err, 'crear'); }
});

router.post('/admin/:id/reiniciar', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    await reiniciarCuentaDemo(req.params.id);
    res.json({ ok: true, mensaje: 'Cuenta demo reiniciada', cuentas: await listarCuentasDemo() });
  } catch (err: any) { responderError(res, err, 'reiniciar'); }
});

router.delete('/admin/:id', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    const demo = await prisma.user.findUnique({ where: { id: req.params.id }, select: { cedula: true, nombre: true } });
    await eliminarCuentaDemo(req.params.id);
    await prisma.auditLog.create({
      data: { userId: req.user!.id, accion: 'ELIMINAR_CUENTA_DEMO', tabla: 'users', registroId: req.params.id, ip: req.ip, datos: { cedula: demo?.cedula, nombre: demo?.nombre } },
    }).catch(() => {});
    res.json({ ok: true, mensaje: 'Cuenta demo eliminada', cuentas: await listarCuentasDemo() });
  } catch (err: any) { responderError(res, err, 'eliminar'); }
});

export default router;
