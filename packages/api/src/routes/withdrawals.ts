import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../index';
import { authenticate, requireAdmin } from '../middleware/auth';
import { walletLimiter } from '../middleware/rateLimiter';
import { encrypt, decrypt, maskAccount, genCodigo } from '../utils/security';
import { logger } from '../utils/logger';
import { exigir2fa } from '../utils/verificacion2fa';

import { conCuenta, miembrosDe, saldoVisible } from '../utils/cuentas';
import { getPayoutDetalle, KushkiError } from '../utils/kushki';
import { enviarRetiroPorKushki } from '../utils/enviarRetiro';
import { pinValido } from './auth';
import { rangoHistorial, PERIODOS_HISTORIAL, type PeriodoHistorial } from './wallet';
import { destinoDeDispersion, credencialesDePago, esDirecto } from '../utils/comerciosKushki';
import { completarRetiro, revertirRetiro, EstadoRetiro } from '../utils/retiros';
import { limiteDe, retiradoHoy } from '../utils/limitesRetiro';
import { retiroDemo, ErrorDemo } from '../utils/demo';

const router = Router();

class ApiError extends Error {
  status: number;
  constructor(status: number, mensaje: string) {
    super(mensaje);
    this.status = status;
  }
}

async function getConfigNumber(clave: string, fallback: number): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave } });
  return cfg ? Number.parseFloat(cfg.valor) : fallback;
}

function mapWithdrawal(w: any, opts: { mask?: boolean } = {}) {
  const cuenta = decrypt(w.numeroCuenta);
  const monto = Number.parseFloat(w.monto.toString());
  const montoNeto = Number.parseFloat(w.montoNeto.toString());
  return { id: w.id, banco_nombre: w.bancoNombre, tipo_cuenta: w.tipoCuenta, nombre_titular: w.nombreTitular, cedula_titular: decrypt(w.cedulaTitular), numero_cuenta: opts.mask ? undefined : cuenta, numero_cuenta_masked: opts.mask ? maskAccount(cuenta) : undefined, monto, monto_neto: montoNeto, concepto: w.concepto, status: w.status, motivo: w.motivo, notas_admin: w.notasAdmin, payout_ticket: w.payoutTicket, usuario_nombre: w.user?.nombre, usuario_cedula: w.user?.cedula, created_at: w.createdAt, aprobado_at: w.aprobadoAt };
}

// ══ POST /api/withdrawals ══
// La cuenta de destino llega escrita o, con cuentaId, es una de las cuentas inscritas de quien retira ("Mis bancos"):
// en ese caso los datos se leen aquí, porque la pantalla solo conoce el número enmascarado.
const cuentaSchema = z.object({
  bancoNombre: z.string().min(2).max(120),
  tipoCuenta: z.string().min(2).max(40),
  numeroCuenta: z.string().min(4).max(40),
  cedulaTitular: z.string().min(4).max(30),
  nombreTitular: z.string().min(3).max(200),
});
const crearSchema = z.object({
  monto: z.number().int().positive(),
  cuentaId: z.string().min(1).max(60).optional(),
});
const conceptoSchema = z.string().trim().min(3).max(100);

router.post('/', authenticate, walletLimiter, conCuenta('retirar'), exigir2fa, async (req: Request, res: Response) => {
  const parse = crearSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos de retiro incompletos o inválidos' });
  const { monto, cuentaId } = parse.data;
  const conConcepto = conceptoSchema.safeParse(req.body.concepto);
  if (!conConcepto.success) return res.status(400).json({ ok: false, mensaje: 'Escribe el concepto del retiro (entre 3 y 100 letras). Si no ves ese campo, recarga la página' });
  const concepto = conConcepto.data;

  try {
    let datosCuenta: unknown = req.body;
    if (cuentaId) {
      const inscrita = await prisma.bankAccount.findFirst({ where: { id: cuentaId, userId: req.user!.id, activa: true } });
      if (!inscrita) return res.status(404).json({ ok: false, mensaje: 'Esa cuenta ya no está inscrita. Elige otra' });
      datosCuenta = { ...inscrita, numeroCuenta: decrypt(inscrita.numeroCuenta), cedulaTitular: decrypt(inscrita.cedulaTitular) };
    }
    const cuenta = cuentaSchema.safeParse(datosCuenta);
    if (!cuenta.success) return res.status(400).json({ ok: false, mensaje: 'Datos de retiro incompletos o inválidos' });
    const { bancoNombre, tipoCuenta, numeroCuenta, cedulaTitular, nombreTitular } = cuenta.data;

    // Cuenta demo: el retiro queda enviado de inmediato y no sale dinero ni se llama a ningún banco
    if (req.cuenta!.esDemo) {
      const minimoDemo = await getConfigNumber('monto_minimo_retiro', 5000);
      if (monto < minimoDemo) return res.status(400).json({ ok: false, mensaje: `El monto mínimo de retiro es ${minimoDemo.toLocaleString('es-CO')} COP` });
      const saldoDemo = await retiroDemo({ titularId: req.cuenta!.titularId, userId: req.user!.id, bancoNombre, tipoCuenta, nombreTitular, numeroCuenta, cedulaTitular, monto, concepto });
      return res.status(201).json({ ok: true, estado: 'procesado', mensaje: 'Retiro enviado (cuenta demo: no sale dinero real)', saldo: saldoVisible(req.cuenta, saldoDemo) });
    }

    // Retiro directo: si el cliente tiene Branch con la dispersión encendida, el retiro sale solo por Kushki, sin aprobación de un admin.
    // Como nadie lo revisa antes de salir, exige el PIN de quien lo pide (además del código por correo si tiene verificación en dos pasos).
    const destino = await destinoDeDispersion(req.user!.id);
    const directo = esDirecto(destino);
    if (directo) {
      if (typeof req.body?.pin !== 'string' || req.body.pin === '') return res.status(400).json({ ok: false, requierePin: true, mensaje: 'Ingresa tu PIN de 4 dígitos para confirmar el retiro' });
      const pin = await pinValido(req.user!.id, req.body.pin);
      if (!pin.ok) return res.status(pin.status).json({ ok: false, requierePin: true, mensaje: pin.mensaje });
    }

    const [minimo, limiteDiario] = await Promise.all([
      getConfigNumber('monto_minimo_retiro', 5000),
      limiteDe(req.cuenta!.titularId),
    ]);

    if (monto < minimo) {
      return res.status(400).json({ ok: false, mensaje: `El monto mínimo de retiro es ${minimo.toLocaleString('es-CO')} COP` });
    }

    // El límite diario es por billetera: cuenta los retiros de todas las
    // subcuentas que la comparten.
    const miembros = await miembrosDe(req.cuenta!.titularId);
    const yaRetirado = await retiradoHoy(miembros);
    if (yaRetirado + monto > limiteDiario) {
      const queda = Math.max(0, limiteDiario - yaRetirado);
      return res.status(400).json({ ok: false, mensaje: `Superas el límite diario de retiro (${limiteDiario.toLocaleString('es-CO')} COP). Hoy puedes retirar ${queda.toLocaleString('es-CO')} COP más` });
    }

    const { saldo: nuevoSaldo, retiro } = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { userId: req.cuenta!.titularId } });
      if (!wallet) throw new ApiError(404, 'Billetera no encontrada');

      const debit = await tx.wallet.updateMany({
        where: { id: wallet.id, saldo: { gte: monto } },
        data: { saldo: { decrement: monto } },
      });
      if (debit.count === 0) throw new ApiError(400, 'Saldo insuficiente');

      const walletAfter = await tx.wallet.findUnique({ where: { id: wallet.id } });
      const saldoDespues = Number.parseFloat(walletAfter!.saldo.toString());
      const saldoAntes = saldoDespues + monto;

      const withdrawal = await tx.withdrawal.create({
        data: {
          userId: req.user!.id,
          bancoNombre,
          tipoCuenta,
          nombreTitular,
          numeroCuenta: encrypt(numeroCuenta),
          cedulaTitular: encrypt(cedulaTitular),
          monto,
          montoNeto: monto,
          concepto,
          status: 'pendiente',
        },
      });

      await tx.transaction.create({
        data: {
          walletId: wallet.id,
          userId: req.user!.id,
          codigo: genCodigo('RET'),
          categoria: 'retiro',
          descripcion: `Retiro a ${bancoNombre}`,
          montoBruto: monto,
          comisionPct: 0,
          comisionValor: 0,
          montoNeto: -monto,
          saldoAntes,
          saldoDespues,
          status: 'pendiente',
          metadata: { withdrawalId: withdrawal.id },
        },
      });

      return { saldo: saldoDespues, retiro: withdrawal };
    });

    logger.info('Retiro solicitado', { userId: req.user!.id, monto, directo });
    if (destino.tipo === 'manual' || !directo) {
      return res.status(201).json({ ok: true, mensaje: 'Solicitud de retiro creada · se envía por transferencia ACH', saldo: saldoVisible(req.cuenta, nuevoSaldo) });
    }

    // Retiro directo: se envía por Kushki ahora mismo (con la cuenta de payouts de TrendPay o con las llaves del Branch del cliente)
    const r = await enviarRetiroPorKushki(retiro, destino, { actorId: req.user!.id, ip: req.ip, automatico: true });
    const saldoActual = async () => saldoVisible(req.cuenta, Number.parseFloat((await prisma.wallet.findUnique({ where: { userId: req.cuenta!.titularId } }))!.saldo.toString()));
    if (r.tipo === 'rechazado_por_kushki') {
      return res.status(422).json({ ok: false, mensaje: `No se pudo enviar el retiro (${r.explicacion}). ${r.devuelto ? 'Tu saldo fue devuelto. ' : ''}Si se repite, contacta a TrendPay.`, saldo: await saldoActual() });
    }
    if (r.tipo === 'sin_confirmar') {
      return res.status(201).json({ ok: true, estado: 'en_proceso', mensaje: 'Recibimos tu retiro, pero todavía no pudimos confirmar el envío con el banco. TrendPay lo está revisando', saldo: await saldoActual() });
    }
    if (r.tipo === 'ya_procesado') return res.status(201).json({ ok: true, estado: 'en_proceso', mensaje: 'Tu retiro ya está en proceso', saldo: await saldoActual() });
    if (r.estado === 'rechazado') {
      return res.status(422).json({ ok: false, mensaje: 'El banco rechazó el envío. Tu saldo fue devuelto', saldo: await saldoActual() });
    }
    const mensajes = { procesado: 'Retiro enviado y confirmado por el banco', en_proceso: 'Retiro enviado · el banco lo confirmará en minutos u horas hábiles (hasta 72 h hábiles)' } as const;
    res.status(201).json({ ok: true, estado: r.estado, mensaje: mensajes[r.estado], saldo: await saldoActual() });
  } catch (err: any) {
    if (err instanceof ApiError) return res.status(err.status).json({ ok: false, mensaje: err.message });
    if (err instanceof ErrorDemo) return res.status(err.status).json({ ok: false, mensaje: err.message });
    logger.error('Error creando retiro', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error creando el retiro' });
  }
});

// ══ GET /api/withdrawals/modo ══
// Le dice a la pantalla de retiro si el retiro de esta cuenta sale directo por Kushki (pide PIN) o espera la aprobación de TrendPay.
router.get('/modo', authenticate, conCuenta(), async (req: Request, res: Response) => {
  try {
    const directo = esDirecto(await destinoDeDispersion(req.user!.id));
    // El tope diario solo se le muestra a quien puede retirar (las demás tiendas no ven los retiros); la cuenta demo no tiene tope
    if (!req.cuenta!.permisos.retirar || req.cuenta!.esDemo) return res.json({ ok: true, directo });
    const { titularId } = req.cuenta!;
    const [limiteDiario, retirado] = await Promise.all([limiteDe(titularId), miembrosDe(titularId).then(retiradoHoy)]);
    res.json({ ok: true, directo, limiteDiario, disponibleHoy: Math.max(0, limiteDiario - retirado) });
  } catch (err: any) {
    logger.error('Error consultando el modo de retiro', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error consultando el modo de retiro' });
  }
});

// ══ GET /api/withdrawals/me ══
router.get('/me', authenticate, conCuenta(), async (req: Request, res: Response) => {
  try {
    const miembros = await miembrosDe(req.cuenta!.titularId);
    // ?periodo=hoy|ayer|7d|30d|mes|mes_anterior|todo (hora de Colombia), igual que el historial; sin periodo, los últimos 100
    const periodo = (PERIODOS_HISTORIAL as readonly string[]).includes(String(req.query.periodo)) ? (req.query.periodo as PeriodoHistorial) : null;
    const rango = periodo ? rangoHistorial(periodo) : {};
    const withdrawals = await prisma.withdrawal.findMany({
      // Una tienda solo ve los retiros que ella misma pidió; los de la empresa los ve la cuenta principal
      where: { userId: req.cuenta!.esSubcuenta ? req.user!.id : { in: miembros }, ...(rango.gte || rango.lt ? { createdAt: rango } : {}) },
      include: { user: { select: { nombre: true, cedula: true } } },
      orderBy: { createdAt: 'desc' },
      take: periodo ? 1000 : 100,
    });
    res.json({ ok: true, retiros: withdrawals.map((w) => mapWithdrawal(w, { mask: true })) });
  } catch (err: any) {
    logger.error('Error consultando retiros propios', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error consultando retiros' });
  }
});

// ══ GET /api/withdrawals/pending ══
router.get('/pending', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  try {
    const withdrawals = await prisma.withdrawal.findMany({
      where: { status: 'pendiente', user: { esDemo: false } }, // los retiros de la cuenta demo no salen a ningún banco
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { nombre: true, cedula: true } } },
    });
    // Cada retiro dice si se puede enviar por Kushki (con las llaves de su Branch o las de TrendPay) o hay que transferirlo a mano
    const destinos = await Promise.all(withdrawals.map((w) => destinoDeDispersion(w.userId)));
    const retiros = withdrawals.map((w, i) => ({ ...mapWithdrawal(w), ach: destinos[i].tipo !== 'manual', via_branch: destinos[i].tipo === 'branch', directo: esDirecto(destinos[i]) }));
    res.json({ ok: true, ach: retiros.some((r) => r.ach), retiros });
  } catch (err: any) {
    logger.error('Error consultando retiros pendientes', { err: err.message });
    res.status(500).json({ ok: false, mensaje: 'Error consultando retiros pendientes' });
  }
});

// ══ GET /api/withdrawals ══ (admin — todos, para el historial del panel)
router.get('/', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    const limit = Number.parseInt(req.query.limit as string) || 200;
    const withdrawals = await prisma.withdrawal.findMany({
      where: { user: { esDemo: false } },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { user: { select: { nombre: true, cedula: true } } },
    });
    res.json({ ok: true, retiros: withdrawals.map((w) => mapWithdrawal(w, { mask: true })) });
  } catch (err: any) {
    logger.error('Error consultando retiros', { err: err.message });
    res.status(500).json({ ok: false, mensaje: 'Error consultando retiros' });
  }
});

// ══ GET /api/withdrawals/:id/kushki ══ (admin — estado en vivo de la dispersión)
router.get('/:id/kushki', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    const withdrawal = await prisma.withdrawal.findUnique({ where: { id: req.params.id } });
    if (!withdrawal) return res.status(404).json({ ok: false, mensaje: 'Retiro no encontrado' });
    if (!withdrawal.payoutTicket) return res.status(404).json({ ok: false, mensaje: 'Este retiro no se envió por Kushki' });

    const cred = await credencialesDePago({ comercioId: withdrawal.payoutComercioId });
    const detalle = cred ? await getPayoutDetalle(withdrawal.payoutTicket, cred) : await getPayoutDetalle(withdrawal.payoutTicket);
    res.json({ ok: true, ticket: withdrawal.payoutTicket, referencia: withdrawal.payoutReference, ...detalle });
  } catch (err: any) {
    const status = err instanceof KushkiError ? err.status : 500;
    logger.error('Error consultando dispersión en Kushki', { err: err.message, id: req.params.id });
    res.status(status).json({ ok: false, mensaje: err.message || 'Error consultando Kushki' });
  }
});

// ══ GET /api/withdrawals/:id/respuestas ══ (admin — historial de respuestas de Kushki guardadas)
router.get('/:id/respuestas', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    const withdrawal = await prisma.withdrawal.findUnique({ where: { id: req.params.id } });
    if (!withdrawal) return res.status(404).json({ ok: false, mensaje: 'Retiro no encontrado' });
    res.json({
      ok: true,
      ticket: withdrawal.payoutTicket,
      referencia: withdrawal.payoutReference,
      respuestas: Array.isArray(withdrawal.payoutRespuestas) ? withdrawal.payoutRespuestas : [],
    });
  } catch (err: any) {
    logger.error('Error consultando respuestas de Kushki', { err: err.message, id: req.params.id });
    res.status(500).json({ ok: false, mensaje: 'Error consultando las respuestas' });
  }
});

// ══ PUT /api/withdrawals/:id/approve ══
// Con KUSHKI_PAYOUTS_ENABLED el retiro se envía por Kushki (dispersión ACH) y
// queda "en_proceso" hasta que el banco responde; sin él, el admin transfiere a
// mano y esto solo lo marca como procesado. Un retiro "en_proceso" sin ticket
// (envío que no se pudo confirmar) también se cierra a mano.
router.put('/:id/approve', authenticate, requireAdmin, async (req: Request, res: Response) => {
  try {
    const withdrawal = await prisma.withdrawal.findUnique({ where: { id: req.params.id } });
    if (!withdrawal) return res.status(404).json({ ok: false, mensaje: 'Retiro no encontrado' });
    if (withdrawal.status === 'en_proceso' && withdrawal.payoutTicket) {
      return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue enviado por Kushki y está esperando al banco' });
    }
    if (withdrawal.status !== 'pendiente' && withdrawal.status !== 'en_proceso') {
      return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue procesado' });
    }

    // Con qué llaves se envía: las del Branch del cliente (si tiene la dispersión encendida), las de TrendPay, o a mano
    const destino = await destinoDeDispersion(withdrawal.userId);

    // manual: el admin ya transfirió por su cuenta (banco no soportado, Kushki caído, etc.)
    if (withdrawal.status === 'en_proceso' || req.body?.manual === true || destino.tipo === 'manual') {
      const ok = await prisma.$transaction((tx) => completarRetiro(tx, withdrawal, { desde: ['pendiente', 'en_proceso'], actorId: req.user!.id, ip: req.ip }));
      if (!ok) return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue procesado' });
      return res.json({ ok: true, mensaje: 'Retiro aprobado' });
    }

    // Se reclama antes de llamar a Kushki (dentro de enviarRetiroPorKushki) para que dos clics seguidos no envíen el dinero dos veces.
    const r = await enviarRetiroPorKushki(withdrawal, destino, { actorId: req.user!.id, ip: req.ip });
    if (r.tipo === 'ya_procesado') return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue procesado' });
    if (r.tipo === 'rechazado_por_kushki') return res.status(422).json({ ok: false, mensaje: `${r.explicacion}. El retiro sigue pendiente; puedes transferirlo a mano.` });
    if (r.tipo === 'sin_confirmar') return res.status(502).json({ ok: false, mensaje: 'No se pudo confirmar el envío con Kushki. Revísalo en el panel de Kushki antes de reintentar.' });

    const mensajes: Record<EstadoRetiro, string> = {
      procesado: 'Retiro enviado y confirmado por el banco',
      rechazado: 'El banco rechazó el envío · saldo devuelto al usuario',
      en_proceso: 'Envío iniciado en Kushki · el banco lo confirmará en breve (hasta 72 h hábiles)',
    };
    res.json({ ok: true, estado: r.estado, mensaje: mensajes[r.estado] });
  } catch (err: any) {
    logger.error('Error aprobando retiro', { err: err.message, id: req.params.id });
    res.status(500).json({ ok: false, mensaje: 'Error aprobando el retiro' });
  }
});

// ══ PUT /api/withdrawals/:id/reject ══
const rejectSchema = z.object({ motivo: z.string().max(300).optional() });

router.put('/:id/reject', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = rejectSchema.safeParse(req.body);
  const motivo = (parse.success ? parse.data.motivo : undefined) || 'Rechazado por administrador';

  try {
    const withdrawal = await prisma.withdrawal.findUnique({ where: { id: req.params.id } });
    if (!withdrawal) return res.status(404).json({ ok: false, mensaje: 'Retiro no encontrado' });
    if (withdrawal.status === 'en_proceso' && withdrawal.payoutTicket) {
      return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue enviado por Kushki; el banco definirá si se devuelve el saldo' });
    }
    if (withdrawal.status !== 'pendiente' && withdrawal.status !== 'en_proceso') {
      return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue procesado' });
    }

    const ok = await prisma.$transaction((tx) => revertirRetiro(tx, withdrawal, { desde: ['pendiente', 'en_proceso'], motivo, actorId: req.user!.id, ip: req.ip }));
    if (!ok) return res.status(400).json({ ok: false, mensaje: 'Este retiro ya fue procesado' });

    res.json({ ok: true, mensaje: 'Retiro rechazado · saldo revertido' });
  } catch (err: any) {
    logger.error('Error rechazando retiro', { err: err.message, id: req.params.id });
    res.status(500).json({ ok: false, mensaje: 'Error rechazando el retiro' });
  }
});

export default router;
