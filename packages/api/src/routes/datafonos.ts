import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../index';
import { authenticate, requireAdmin } from '../middleware/auth';
import { walletLimiter, webhookLimiter } from '../middleware/rateLimiter';
import { conCuenta, miembrosDe } from '../utils/cuentas';
import { logger } from '../utils/logger';
import { KushkiError } from '../utils/kushki';
import { enviarCobroAsync, enviarReembolsoAsync, businessCodeDeTitular, infoTerminal, veVentasSinIdentificar } from '../utils/kushkiOne';
import {
  comisionDatafonoPct, comisionDatafonoDeEmpresa, comisionesPropias, guardarComisionDatafonoEmpresa, guardarComisionDatafonoPct, webhookDatafonoUrl, tokenWebhookValido, datafonosListosParaEmpresa, urlPublicaApi,
  terminalOcupado, procesarEvento, resolverCobro, resolverReembolso, netoDelCobro, type CobroConTerminal,
} from '../utils/datafonos';
import { esSerialDemo } from '../utils/esDemo';
import { registrarWebhook } from '../utils/kushkiWebhookLog';
import { firmaKushkiValida } from '../utils/kushkiWebhook';
import { terminalDelAviso, webhookSecretDeTitular, procesarAvisoTerminal, claveDelAviso, resumenParaRegistro, serialesDelAviso } from '../utils/ventasTerminal';
import { encrypt } from '../utils/security';
import { sincronizarEmpresa } from '../utils/sincronizarVentas';
import { canalDeTerminal } from '../utils/ventasWeb';
import { leerCliente } from '../utils/clienteWeb';
import { identificarDatafonos, PREFIJO_SIN_IDENTIFICAR } from '../utils/identificarDatafonos';
import { emparejarMarcas } from '../utils/marcasCaja';
import { importarVentasCsv } from '../utils/importarVentas';
import { comisionFijaPesos, comisionDatafono, comisionDescontada } from '../utils/comision';
import { planRecalculo, aplicarRecalculo } from '../utils/recalcularComision';
import multer from 'multer';
import { terminaEn } from '../utils/comerciosKushki';

const router = Router();
const subidaCsv = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

// El mensaje de Kushki con su código, para que quien lo lea pueda decirle a Kushki exactamente qué pasó
function descripcionDeError(err: KushkiError): string {
  const codigo = err.codigo ? ` [${err.codigo}]` : '';
  return `${err.message}${codigo}`;
}

const MONTO_MIN = 1000;
const MONTO_MAX = 50_000_000;

const mapCobro = (c: CobroConTerminal) => ({
  id: c.id,
  estado: c.estado,
  estadoTerminal: c.estadoTerminal,
  detalle: c.detalle,
  monto: Number(c.monto),
  terminal: c.terminal.alias,
  ticketNumber: c.ticketNumber,
  neto: netoDelCobro(c),
  tipo: c.tipo,       // cobro | reembolso
  origen: c.origen,   // terminal (digitado en el datáfono) | trendpay
  canal: canalDeTerminal(c.terminal), // de dónde vino: un datáfono, la página web o un Smartlink
  cliente: leerCliente(c.clienteCif), // quién pagó en línea (solo página web y Smartlinks)
  creado: c.createdAt,
});

// ══ GET /api/datafonos/terminales ══
// Los datáfonos que la cuenta puede usar: todos los de la empresa si es la cuenta padre; si es una sede, los asignados a
// ella y los que no tienen sede.
router.get('/terminales', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const cuenta = req.cuenta!;
  const terminales = await prisma.terminalKushki.findMany({
    where: { titularId: cuenta.titularId, activo: true, ...(cuenta.esSubcuenta ? { OR: [{ sedeId: req.user!.id }, { sedeId: null }] } : {}) },
    orderBy: { alias: 'asc' },
  });
  const disponible = cuenta.esDemo || (await datafonosListosParaEmpresa(cuenta.titularId)).listo; // la demo tiene datáfonos ficticios
  const ocupados = await Promise.all(terminales.map((t) => terminalOcupado(t.id)));
  res.json({
    ok: true,
    disponible,
    // virtual: no es un aparato (la página web o el datáfono "sin identificar"); no se puede elegir como caja
    terminales: terminales.map((t, i) => ({ id: t.id, alias: t.alias, modelo: t.modelo, ocupado: ocupados[i], virtual: terminalVirtual(t) })),
  });
});

// La página web y el datáfono "sin identificar" no son aparatos de verdad
const terminalVirtual = (t: { serial: string; modelo: string }) =>
  t.modelo === 'WEB' || t.serial.startsWith(PREFIJO_SIN_IDENTIFICAR) || t.serial.startsWith('WEB-');

// ══ MODO CAJA ══
// En cada datáfono se elige una vez qué caja es (queda guardado en ese aparato) y el cajero anota el monto de cada venta que cobró.
// TrendPay empareja esa anotación con la venta de Kushki (mismo monto, hora cercana) y la pasa a esa caja y a su tienda.
const marcaSchema = z.object({ terminalId: z.string().uuid(), monto: z.number().int().min(MONTO_MIN).max(MONTO_MAX) });

// El aparato tiene que ser un datáfono real de la empresa, y una tienda solo puede usar los suyos (o los que no tienen tienda)
async function cajaDeLaCuenta(req: Request, terminalId: string) {
  const cuenta = req.cuenta!;
  const t = await prisma.terminalKushki.findUnique({ where: { id: terminalId } });
  if (!t || !t.activo || t.titularId !== cuenta.titularId || terminalVirtual(t)) return null;
  if (cuenta.esSubcuenta && t.sedeId && t.sedeId !== req.user!.id) return null;
  return t;
}

const mapMarca = (m: { id: string; monto: { toString(): string }; cobroId: string | null; createdAt: Date }) => ({
  id: m.id, monto: Number(m.monto), identificada: !!m.cobroId, creada: m.createdAt,
});

// ══ POST /api/datafonos/caja/ventas ══
router.post('/caja/ventas', authenticate, walletLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const parse = marcaSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: `El monto debe ser un número entero entre ${MONTO_MIN.toLocaleString('es-CO')} y ${MONTO_MAX.toLocaleString('es-CO')} COP` });
  const terminal = await cajaDeLaCuenta(req, parse.data.terminalId);
  if (!terminal) return res.status(404).json({ ok: false, mensaje: 'Esta caja no existe o no es de tu cuenta. Vuelve a elegir qué caja es este aparato.' });

  const marca = await prisma.marcaVentaCaja.create({
    data: { titularId: terminal.titularId, terminalId: terminal.id, registradaPor: req.user!.id, monto: parse.data.monto },
  });
  // Si la venta de Kushki ya llegó, se pasa a la caja de una vez; si no, se empareja cuando llegue (cada 2 minutos)
  try { await emparejarMarcas(terminal.titularId); } catch (err: any) {
    logger.error('No se pudo emparejar la marca de caja al momento', { err: err.message, marcaId: marca.id });
  }
  const actual = await prisma.marcaVentaCaja.findUnique({ where: { id: marca.id } });
  res.status(201).json({ ok: true, caja: terminal.alias, marca: mapMarca(actual ?? marca) });
});

// ══ GET /api/datafonos/caja/ventas?terminalId= ══
// Lo que se anotó hoy en esa caja, y si ya se encontró la venta de Kushki
router.get('/caja/ventas', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const terminalId = typeof req.query.terminalId === 'string' ? req.query.terminalId : '';
  if (!z.string().uuid().safeParse(terminalId).success) return res.status(400).json({ ok: false, mensaje: 'Falta la caja' });
  const terminal = await cajaDeLaCuenta(req, terminalId);
  if (!terminal) return res.status(404).json({ ok: false, mensaje: 'Esta caja no existe o no es de tu cuenta. Vuelve a elegir qué caja es este aparato.' });
  const marcas = await prisma.marcaVentaCaja.findMany({
    where: { terminalId, createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) } },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  res.json({ ok: true, caja: terminal.alias, marcas: marcas.map(mapMarca) });
});

// ══ DELETE /api/datafonos/caja/ventas/:id ══
// Borra una anotación equivocada, solo mientras no se haya emparejado con una venta
router.delete('/caja/ventas/:id', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const marca = await prisma.marcaVentaCaja.findUnique({ where: { id: String(req.params.id) } });
  if (!marca || marca.titularId !== req.cuenta!.titularId || !(await cajaDeLaCuenta(req, marca.terminalId))) {
    return res.status(404).json({ ok: false, mensaje: 'No se encontró esa anotación' });
  }
  const r = await prisma.marcaVentaCaja.deleteMany({ where: { id: marca.id, cobroId: null } });
  if (r.count === 0) return res.status(409).json({ ok: false, mensaje: 'Esa venta ya se pasó a la caja; no se puede borrar' });
  res.json({ ok: true });
});

// ══ POST /api/datafonos/cobros ══
const cobroSchema = z.object({ terminalId: z.string().uuid(), monto: z.number().int().min(MONTO_MIN).max(MONTO_MAX) });

router.post('/cobros', authenticate, walletLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const parse = cobroSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: `El monto debe ser un número entero entre ${MONTO_MIN.toLocaleString('es-CO')} y ${MONTO_MAX.toLocaleString('es-CO')} COP` });
  const { terminalId, monto } = parse.data;
  const cuenta = req.cuenta!;

  const terminal = await prisma.terminalKushki.findFirst({
    where: { id: terminalId, titularId: cuenta.titularId, activo: true, ...(cuenta.esSubcuenta ? { OR: [{ sedeId: req.user!.id }, { sedeId: null }] } : {}) },
  });
  if (!terminal) return res.status(404).json({ ok: false, mensaje: 'Datáfono no encontrado' });

  // La empresa dueña del datáfono necesita su Business-Code de Kushki One y la dirección pública del API
  const webhookUrl = await webhookDatafonoUrl();
  if (!cuenta.esDemo && (!webhookUrl || !(await datafonosListosParaEmpresa(cuenta.titularId)).listo)) {
    return res.status(503).json({ ok: false, mensaje: 'El cobro con datáfono todavía no está habilitado para esta empresa' });
  }
  if (await terminalOcupado(terminal.id)) return res.status(409).json({ ok: false, mensaje: 'Ese datáfono tiene un cobro en curso. Espera a que termine' });

  const cobro = await prisma.cobroDatafono.create({
    data: { terminalId: terminal.id, userId: req.user!.id, clientTransactionId: randomUUID(), monto, comisionPct: await comisionDatafonoDeEmpresa(terminal.titularId), comisionFija: await comisionFijaPesos() },
    include: { terminal: true },
  });

  // Cuenta demo: no hay aparato. El cobro se aprueba solo a los pocos segundos, cuando la pantalla pregunta por él (resolverCobro)
  if (cuenta.esDemo) return res.status(201).json({ ok: true, cobro: mapCobro(cobro) });

  try {
    await enviarCobroAsync(terminal.serial, { monto, clientTransactionId: cobro.clientTransactionId, eventsWebhookUrl: webhookUrl!, referencia: cobro.id }) // la demo ya respondió arriba: aquí siempre hay dirección;
  } catch (err: any) {
    const motivo = err instanceof KushkiError ? descripcionDeError(err) : 'No se pudo enviar el cobro';
    await prisma.cobroDatafono.update({ where: { id: cobro.id }, data: { estado: 'error', detalle: motivo.slice(0, 200) } });
    logger.error('No se pudo enviar el cobro al datáfono', { err: err.message, codigo: err.codigo, terminal: terminal.serial, cobroId: cobro.id });
    return res.status(err instanceof KushkiError && err.status === 409 ? 409 : 502).json({ ok: false, mensaje: `No se pudo enviar el cobro al datáfono: ${motivo}` });
  }

  res.status(201).json({ ok: true, cobro: mapCobro(cobro) });
});

// Los cobros los ve la cuenta principal (todos los de su empresa) y la tienda a la que pertenece el datáfono; las demás sedes no
// (Una tienda con datáfonos pero sin llave propia de Kushki ve además las ventas "sin identificar" de la empresa: ver veVentasSinIdentificar)
async function visibilidadCobros(req: Request) {
  const cuenta = req.cuenta!;
  if (!cuenta.esSubcuenta) return { terminal: { titularId: cuenta.titularId } };
  const OR: Prisma.CobroDatafonoWhereInput[] = [{ terminal: { sedeId: req.user!.id } }, { userId: req.user!.id }];
  if (await veVentasSinIdentificar(cuenta, req.user!.id)) OR.push({ terminal: { serial: { startsWith: PREFIJO_SIN_IDENTIFICAR } } });
  return { terminal: { titularId: cuenta.titularId }, OR };
}

// ══ GET /api/datafonos/cobros ══
router.get('/cobros', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const cobros = await prisma.cobroDatafono.findMany({
    where: await visibilidadCobros(req),
    include: { terminal: true },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  // Junto con los QR Bre-B pagados, en el mismo formato, para que "Mis ventas" muestre todo lo que entró
  const qrs = (await cobrosQr(await visibilidadQr(req), undefined, 30)).map((q) => {
    const monto = Number(q.monto);
    return {
      id: q.id, estado: 'aprobado', estadoTerminal: null, detalle: null, monto,
      terminal: tiendaDelQr(q.user) ? `QR Bre-B · ${q.user.nombre}` : 'QR Bre-B',
      ticketNumber: q.ticketNumber, neto: monto - comisionDescontada(monto, Number(q.comisionPct), Number(q.comisionFija)),
      tipo: 'cobro', origen: 'qr', canal: 'qr' as const, creado: q.createdAt,
    };
  });
  const todos = [...cobros.map(mapCobro), ...qrs]
    .sort((a, b) => new Date(b.creado).getTime() - new Date(a.creado).getTime())
    .slice(0, 30);
  res.json({ ok: true, cobros: todos });
});

// ══ POST /api/datafonos/cobros/:id/reembolsar ══
// Anula un cobro aprobado: le pide a Kushki la anulación (void) por el terminal y, cuando Kushki la confirma, descuenta de la
// billetera lo que se había acreditado. Solo la cuenta principal; la billetera debe tener saldo para cubrirlo.
router.post('/cobros/:id/reembolsar', authenticate, walletLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const cuenta = req.cuenta!;
  if (cuenta.esSubcuenta) return res.status(403).json({ ok: false, mensaje: 'Solo la cuenta principal puede hacer reembolsos' });

  const cobro = await prisma.cobroDatafono.findFirst({ where: { id: req.params.id, terminal: { titularId: cuenta.titularId } }, include: { terminal: true } });
  if (!cobro) return res.status(404).json({ ok: false, mensaje: 'Cobro no encontrado' });

  const webhookUrl = await webhookDatafonoUrl();
  if (!cuenta.esDemo && (!webhookUrl || !(await datafonosListosParaEmpresa(cuenta.titularId)).listo)) return res.status(503).json({ ok: false, mensaje: 'El cobro con datáfono todavía no está habilitado para esta empresa' });
  if (cobro.estado !== 'aprobado') return res.status(409).json({ ok: false, mensaje: cobro.estado === 'reembolsando' ? 'Este cobro ya tiene un reembolso en curso' : cobro.estado === 'reembolsado' ? 'Este cobro ya fue reembolsado' : 'Solo se pueden reembolsar cobros aprobados' });
  if (!cobro.transactionReference) return res.status(409).json({ ok: false, mensaje: 'Este cobro no tiene la referencia de Kushki necesaria para reembolsarlo' });
  // Kushki pide esperar al menos 1 minuto después del cobro antes de anularlo (se cuenta desde que se inició el cobro)
  if (!cuenta.esDemo && Date.now() - cobro.createdAt.getTime() < 90_000) return res.status(409).json({ ok: false, mensaje: 'Espera un minuto después del cobro para reembolsarlo' });

  const neto = netoDelCobro(cobro);
  const wallet = await prisma.wallet.findUnique({ where: { userId: cuenta.titularId } });
  if (!wallet || Number(wallet.saldo) < neto) return res.status(409).json({ ok: false, mensaje: 'La billetera no tiene saldo suficiente para cubrir este reembolso' });
  if (await terminalOcupado(cobro.terminalId)) return res.status(409).json({ ok: false, mensaje: 'Ese datáfono tiene un cobro en curso. Espera a que termine' });

  // Se "reclama" el cobro antes de pedírselo a Kushki: dos clics seguidos no mandan dos anulaciones
  const reembolsoClientId = randomUUID();
  const reclamo = await prisma.cobroDatafono.updateMany({ where: { id: cobro.id, estado: 'aprobado' }, data: { estado: 'reembolsando', reembolsoClientId, reembolsadoPor: req.user!.id, detalle: null } });
  if (reclamo.count === 0) return res.status(409).json({ ok: false, mensaje: 'Este cobro ya tiene un reembolso en curso' });

  // Cuenta demo: el reembolso ficticio se aplica de inmediato
  if (cuenta.esDemo) {
    const r = await resolverReembolso({ ...cobro, estado: 'reembolsando', reembolsoClientId });
    return res.status(202).json({ ok: true, mensaje: 'Reembolso aplicado (demostración)', cobro: mapCobro({ ...cobro, estado: r.estado }) });
  }

  try {
    await enviarReembolsoAsync(cobro.terminal.serial, { monto: Number(cobro.monto), transactionReference: cobro.transactionReference, clientTransactionId: reembolsoClientId, eventsWebhookUrl: webhookUrl! }); // la demo ya respondió arriba
  } catch (err: any) {
    const motivo = err instanceof KushkiError ? descripcionDeError(err) : 'No se pudo enviar el reembolso';
    await prisma.cobroDatafono.updateMany({ where: { id: cobro.id, estado: 'reembolsando' }, data: { estado: 'aprobado', reembolsoClientId: null, detalle: motivo.slice(0, 200) } });
    logger.error('No se pudo enviar el reembolso al datáfono', { err: err.message, codigo: err.codigo, cobroId: cobro.id });
    return res.status(err instanceof KushkiError && err.status === 409 ? 409 : 502).json({ ok: false, mensaje: `No se pudo enviar el reembolso: ${motivo}` });
  }
  res.status(202).json({ ok: true, mensaje: 'Reembolso enviado. La billetera se descuenta cuando Kushki lo confirme', cobro: mapCobro({ ...cobro, estado: 'reembolsando' }) });
});

// ══ GET /api/datafonos/cobros/:id ══
// La pantalla lo consulta cada pocos segundos. Si pasaron más de 20 s y sigue pendiente, además se le pregunta a Kushki
// (por si el aviso se perdió); ese error nunca rompe la respuesta.
router.get('/cobros/:id', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const donde = { id: req.params.id, ...(await visibilidadCobros(req)) };
  let cobro = await prisma.cobroDatafono.findFirst({ where: donde, include: { terminal: true } });
  if (!cobro) return res.status(404).json({ ok: false, mensaje: 'Cobro no encontrado' });

  const enReembolso = cobro.estado === 'reembolsando';
  if ((cobro.estado === 'pendiente' || enReembolso) && (esSerialDemo(cobro.terminal.serial) || Date.now() - (enReembolso ? cobro.updatedAt : cobro.createdAt).getTime() > 20_000)) {
    try {
      await (enReembolso ? resolverReembolso(cobro) : resolverCobro(cobro));
      cobro = (await prisma.cobroDatafono.findFirst({ where: donde, include: { terminal: true } })) ?? cobro;
    } catch (err: any) {
      logger.warn('No se pudo consultar el cobro de datáfono', { err: err.message, cobroId: cobro.id });
    }
  }
  res.json({ ok: true, cobro: mapCobro(cobro) });
});

// ══ Resumen de ventas por tienda ══
// Lo cobrado y aprobado en cada tienda (sede) y en cada datáfono. Una sede solo ve lo suyo; la empresa ve todas sus tiendas.
const DESFASE_COLOMBIA_MS = 5 * 3_600_000; // Colombia es UTC-5 todo el año
const PERIODOS = ['hoy', '7d', 'mes'] as const;
type Periodo = typeof PERIODOS[number];

// Inicio del período en hora de Colombia (como instante UTC)
export function inicioDePeriodo(periodo: Periodo, ahora = Date.now()): Date {
  const local = new Date(ahora - DESFASE_COLOMBIA_MS); // sus campos UTC son la hora de Colombia
  const dia = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const inicioLocal = periodo === 'hoy' ? dia : periodo === '7d' ? dia - 6 * 86_400_000 : Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return new Date(inicioLocal + DESFASE_COLOMBIA_MS);
}

interface FilaResumen { cobros: number; bruto: number; comision: number; neto: number }
const vacia = (): FilaResumen => ({ cobros: 0, bruto: 0, comision: 0, neto: 0 });
// monto ya viene con signo (negativo en un reembolso); el contador solo cuenta cobros, no reembolsos
function sumar(fila: FilaResumen, monto: number, pct: number, signo = 1, fija = 0, comisionDada?: number) {
  const comision = signo < 0 ? 0 : (comisionDada ?? comisionDatafono(monto, pct, fija)); // un reembolso no lleva comisión
  fila.cobros += signo > 0 ? 1 : 0; fila.bruto += monto; fila.comision += comision; fila.neto += monto - comision;
}

type CanalVenta = 'datafono' | 'web' | 'link' | 'qr';

// ══ Cobros con QR Bre-B ══
// Los QR que genera una tienda (o la cuenta principal) en "Cobrar" y que el cliente pagó. Cuentan como ventas de esa tienda.
// Lo ve la cuenta principal (los de todas sus tiendas) y la tienda que generó el QR.
async function visibilidadQr(req: Request) {
  const cuenta = req.cuenta!;
  return cuenta.esSubcuenta ? { userId: req.user!.id } : { userId: { in: await miembrosDe(cuenta.titularId) } };
}

type FiltroFecha = Date | { gte?: Date; lt?: Date; lte?: Date };
const fechaDe = (f: FiltroFecha) => (f instanceof Date ? { gte: f } : f);

async function cobrosQr(where: object, desde?: FiltroFecha, take?: number) {
  return prisma.kushkiPayment.findMany({
    where: { metodo: 'breb', estado: 'completado', ...(desde ? { createdAt: fechaDe(desde) } : {}), ...where },
    select: {
      id: true, monto: true, comisionPct: true, comisionFija: true, ticketNumber: true, createdAt: true,
      user: { select: { id: true, nombre: true, cuentaPadreId: true, cuentaPadre: { select: { nombre: true } } } },
    },
    orderBy: { createdAt: 'desc' },
    ...(take ? { take } : {}),
  });
}

// La tienda que generó el QR (null si lo generó la cuenta principal)
const tiendaDelQr = (u: { id: string; cuentaPadreId: string | null }) => (u.cuentaPadreId ? u.id : null);

// `desde` puede ser una fecha (desde ahí hasta hoy) o un rango { gte, lt|lte } (el Dashboard de admin)
export async function resumenDeCobros(where: object, desde: FiltroFecha, qrWhere?: object) {
  // Ventas aprobadas y reembolsos (restan el monto completo devuelto). Los cobros mandados desde TrendPay que se anularon dejan de contar.
  const cobros = await prisma.cobroDatafono.findMany({
    where: {
      createdAt: fechaDe(desde),
      AND: [
        { OR: [
          { tipo: 'cobro', estado: 'aprobado' },
          // una venta hecha en el datáfono y luego reembolsada sigue contando; su reembolso (abajo) la resta: el resumen coincide con la billetera
          { tipo: 'cobro', estado: 'reembolsado', origen: 'terminal' },
          { tipo: 'reembolso', estado: 'aprobado' },
        ] },
        where,
      ],
    },
    select: { tipo: true, monto: true, comisionPct: true, comisionFija: true, terminal: { select: { id: true, serial: true, alias: true, modelo: true, sedeId: true, sede: { select: { nombre: true } }, titular: { select: { id: true, nombre: true } } } } },
  });
  const total = vacia();
  const porCanal = { datafono: vacia(), web: vacia(), link: vacia(), qr: vacia() };
  const tiendas = new Map<string, FilaResumen & { empresa: string; sedeId: string | null; nombre: string; terminales: Map<string, FilaResumen & { id: string; alias: string; canal: CanalVenta }> }>();
  for (const c of cobros) {
    const signo = c.tipo === 'reembolso' ? -1 : 1;
    const monto = Number(c.monto) * signo;
    const pct = c.tipo === 'reembolso' ? 0 : Number(c.comisionPct); // el reembolso no devuelve la comisión
    const fija = c.tipo === 'reembolso' ? 0 : Number(c.comisionFija);
    const t = c.terminal;
    const clave = `${t.titular.id}:${t.sedeId ?? ''}`;
    let tienda = tiendas.get(clave);
    if (!tienda) { tienda = { ...vacia(), empresa: t.titular.nombre, sedeId: t.sedeId, nombre: t.sede?.nombre ?? 'Sin tienda asignada', terminales: new Map() }; tiendas.set(clave, tienda); }
    let term = tienda.terminales.get(t.id);
    if (!term) { term = { ...vacia(), id: t.id, alias: t.alias, canal: canalDeTerminal(t) }; tienda.terminales.set(t.id, term); }
    sumar(total, monto, pct, signo, fija); sumar(tienda, monto, pct, signo, fija); sumar(term, monto, pct, signo, fija); sumar(porCanal[term.canal], monto, pct, signo, fija);
  }
  // Los QR Bre-B pagados: un punto de venta "QR Bre-B" en la tienda que los generó. Su comisión se descuenta de lo cobrado, igual
  // que se acreditó en la billetera.
  for (const q of qrWhere ? await cobrosQr(qrWhere, desde) : []) {
    const sedeId = tiendaDelQr(q.user);
    const titularId = q.user.cuentaPadreId ?? q.user.id;
    const clave = `${titularId}:${sedeId ?? ''}`;
    let tienda = tiendas.get(clave);
    if (!tienda) { tienda = { ...vacia(), empresa: q.user.cuentaPadre?.nombre ?? q.user.nombre, sedeId, nombre: sedeId ? q.user.nombre : 'Sin tienda asignada', terminales: new Map() }; tiendas.set(clave, tienda); }
    const idQr = `qr-${clave}`;
    let term = tienda.terminales.get(idQr);
    if (!term) { term = { ...vacia(), id: idQr, alias: 'QR Bre-B', canal: 'qr' }; tienda.terminales.set(idQr, term); }
    const monto = Number(q.monto);
    const comision = comisionDescontada(monto, Number(q.comisionPct), Number(q.comisionFija));
    for (const fila of [total, tienda, term, porCanal.qr]) sumar(fila, monto, 0, 1, 0, comision);
  }
  return {
    total,
    porCanal,
    tiendas: [...tiendas.values()]
      .sort((a, b) => b.bruto - a.bruto)
      .map(({ terminales, ...t }) => ({ ...t, terminales: [...terminales.values()].sort((a, b) => b.bruto - a.bruto) })),
  };
}

const periodoDe = (req: Request): Periodo => (PERIODOS as readonly string[]).includes(req.query.periodo as string) ? (req.query.periodo as Periodo) : 'hoy';

// GET /api/datafonos/resumen?periodo=hoy|7d|mes
router.get('/resumen', authenticate, conCuenta('recargar'), async (req: Request, res: Response) => {
  const cuenta = req.cuenta!;
  // La cuenta principal ve las ventas de todas sus tiendas; una tienda (que no ve el saldo) solo las suyas
  const periodo = periodoDe(req);
  const desde = inicioDePeriodo(periodo);
  const r = await resumenDeCobros(await visibilidadCobros(req), desde, await visibilidadQr(req));
  res.json({ ok: true, periodo, desde, ...r });
});

// ══ POST /api/datafonos/webhooks/tarjeta-presente ══
// Aviso de Kushki por cada venta o reembolso hecho DIRECTAMENTE en el datáfono (el cajero digita el valor en el aparato).
// TrendPay lo refleja: acredita o descuenta la billetera de la empresa y deja el movimiento en la tienda y en la cuenta
// principal. Se autentica con la firma HMAC de Kushki ("Webhook signature" de la consola de esa empresa): quien no la conozca
// no puede inventar una venta. Kushki reintenta cada aviso hasta 7 veces si no recibe 200/201; cada transacción se registra
// una sola vez (por su referencia). Un aviso de un aparato que no está registrado se responde 200 y queda en el registro.
router.post('/webhooks/tarjeta-presente', webhookLimiter, async (req: Request, res: Response) => {
  const aviso: Record<string, any> = req.body && typeof req.body === 'object' ? req.body : {};
  const resumen = resumenParaRegistro(aviso);
  const ticket = claveDelAviso(aviso);
  const registrar = (firmaValida: boolean, estadoHttp: number, detalle: string) =>
    registrarWebhook(req, { ticket, firmaValida, estadoHttp, detalle: `Datáfono · ${detalle}`, cuerpo: resumen });

  try {
    const terminal = await terminalDelAviso(aviso);
    if (!terminal) {
      await registrar(false, 200, `aparato no registrado en TrendPay (serial: ${serialesDelAviso(aviso).join(', ') || 'no viene'})`);
      return res.status(200).json({ ok: true });
    }

    const secreto = await webhookSecretDeTitular(terminal.titularId);
    if (!secreto) {
      await registrar(false, 503, 'falta la firma de webhooks de la empresa (se reintentará)');
      return res.status(503).json({ ok: false });
    }

    const cuerpoCrudo = (req as Request & { rawBody?: Buffer }).rawBody;
    const firmaOk = !!cuerpoCrudo && firmaKushkiValida(cuerpoCrudo, { id: req.get('x-kushki-id'), firma: req.get('x-kushki-signature'), firmaSimple: req.get('x-kushki-simplesignature') }, secreto);
    if (!firmaOk) {
      await registrar(false, 401, req.get('x-kushki-signature') || req.get('x-kushki-simplesignature') ? 'firma inválida: la firma de la empresa no coincide' : 'sin firma');
      return res.status(401).json({ ok: false });
    }

    if (!terminal.activo) {
      await registrar(true, 200, `ignorado: el datáfono ${terminal.alias} está desactivado en TrendPay`);
      return res.status(200).json({ ok: true });
    }

    const r = await procesarAvisoTerminal(terminal, aviso);
    await registrar(true, r.http, r.detalle);
    res.status(r.http).json({ ok: r.http < 400 });
  } catch (err: any) {
    logger.error('Error procesando el aviso de una venta de datáfono', { err: err.message });
    await registrar(false, 500, `error: ${String(err.message).slice(0, 120)}`);
    res.status(500).json({ ok: false });
  }
});

// ══ POST /api/datafonos/webhooks/:token ══
// Aviso de Kushki One por cada cambio de estado de un cobro. No trae firma: la URL lleva un código secreto, solo se
// aceptan avisos del terminal al que se le mandó el cobro y la aprobación se confirma siempre con Kushki antes de
// acreditar. Siempre 2xx salvo que haya que reintentar (Kushki no reintenta los 4xx).
router.post('/webhooks/:token', webhookLimiter, async (req: Request, res: Response) => {
  if (!(await tokenWebhookValido(req.params.token))) {
    await registrarWebhook(req, { firmaValida: false, estadoHttp: 404, detalle: 'Datáfono · código de la URL inválido' });
    return res.status(404).json({ ok: false });
  }

  const cuerpo = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const r = await procesarEvento(cuerpo);
    await registrarWebhook(req, { ticket: typeof cuerpo.client_transaction_id === 'string' ? cuerpo.client_transaction_id : null, firmaValida: true, estadoHttp: r.http, detalle: `Datáfono · ${r.detalle}` });
    res.status(r.http).json({ ok: r.http < 400 });
  } catch (err: any) {
    logger.error('Error procesando el aviso del datáfono', { err: err.message });
    await registrarWebhook(req, { firmaValida: true, estadoHttp: 500, detalle: `Datáfono · error: ${String(err.message).slice(0, 120)}` });
    res.status(500).json({ ok: false });
  }
});

// ══════════════════════════════════════
// ADMIN
// ══════════════════════════════════════
const auditar = (req: Request, accion: string, registroId: string, datos: object) =>
  prisma.auditLog.create({ data: { userId: req.user!.id, accion, tabla: 'terminales_kushki', registroId, ip: req.ip, datos } }).catch(() => {});

const terminalSchema = z.object({
  serial: z.string().trim().regex(/^[A-Za-z0-9_-]{4,64}$/, 'El serial solo lleva letras, números, guion y guion bajo (4 a 64 caracteres)'),
  alias: z.string().trim().min(2).max(60),
  modelo: z.string().trim().min(2).max(40).optional(),
  titularId: z.string().uuid(),
  sedeId: z.string().uuid().nullable().optional(),
});

// La sede debe ser una cuenta hija de la misma empresa
async function validarSede(titularId: string, sedeId: string | null | undefined): Promise<string | null> {
  if (!sedeId) return null;
  const sede = await prisma.user.findUnique({ where: { id: sedeId }, select: { cuentaPadreId: true } });
  return sede?.cuentaPadreId === titularId ? null : 'La sede elegida no pertenece a esa empresa';
}

// GET /api/datafonos/admin/terminales
router.get('/admin/terminales', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  const terminales = await prisma.terminalKushki.findMany({
    where: { titular: { esDemo: false } }, // los datáfonos ficticios de la cuenta demo no se administran aquí
    include: { titular: { select: { nombre: true } }, sede: { select: { nombre: true } }, _count: { select: { cobros: true } } },
    orderBy: [{ titularId: 'asc' }, { alias: 'asc' }],
  });
  // Business-Code por empresa: las que tienen datáfonos (y las que ya tienen código aunque aún no tengan datáfonos)
  const codigos = await prisma.comercioKushkiOne.findMany({ include: { user: { select: { nombre: true } } } });
  type SedeLlave = { id: string; nombre: string; configurado: boolean; termina: string; terminales: number; canal: string };
  const empresas = new Map<string, { titularId: string; nombre: string; configurado: boolean; termina: string; firma: boolean; kushkiOne?: boolean; terminales: number; sedes: SedeLlave[]; comisionPropia?: number | null }>();
  // "Datáfono sin identificar" y "Página web" son terminales virtuales del sistema: no son aparatos físicos y no se cuentan
  const esVirtual = (serial: string) => serial.startsWith('SIN-IDENTIFICAR') || serial.startsWith('WEB-') || serial.startsWith('LINK-');
  for (const t of terminales) {
    const e = empresas.get(t.titularId) ?? { titularId: t.titularId, nombre: t.titular.nombre, configurado: false, termina: '', firma: false, terminales: 0, sedes: [] };
    if (!esVirtual(t.serial)) e.terminales += 1;
    empresas.set(t.titularId, e);
  }
  // La llave de una sede (su propio Branch de Kushki) se muestra dentro de su empresa
  const duenos = await prisma.user.findMany({ where: { id: { in: codigos.map((c) => c.userId) } }, select: { id: true, nombre: true, cuentaPadreId: true, cuentaPadre: { select: { nombre: true } } } });
  const duenoDe = new Map(duenos.map((d) => [d.id, d]));
  for (const c of codigos) {
    const dueno = duenoDe.get(c.userId);
    if (dueno?.cuentaPadreId) {
      // Una tienda con llave propia hace que su empresa aparezca en la lista, aunque la empresa aún no tenga datáfonos ni llave
      if (!empresas.has(dueno.cuentaPadreId)) empresas.set(dueno.cuentaPadreId, { titularId: dueno.cuentaPadreId, nombre: dueno.cuentaPadre?.nombre ?? '', configurado: false, termina: '', firma: false, terminales: 0, sedes: [] });
      continue;
    }
    const e = empresas.get(c.userId) ?? { titularId: c.userId, nombre: c.user.nombre, configurado: false, termina: '', firma: false, terminales: 0, sedes: [] };
    const codigo = await businessCodeDeTitular(c.userId);
    e.firma = !!c.webhookSecretCif && c.activo;
    e.kushkiOne = !!c.kushkiOneCodeCif && c.activo;
    e.configurado = !!codigo;
    e.termina = codigo ? terminaEn(codigo) : '';
    empresas.set(c.userId, e);
  }
  // Todas las sedes de las empresas que se muestran (con o sin llave propia), para poder asignarles una
  const sedesDe = await prisma.user.findMany({ where: { cuentaPadreId: { in: [...empresas.keys()] }, eliminadoAt: null }, select: { id: true, nombre: true, cuentaPadreId: true }, orderBy: { nombre: 'asc' } });
  for (const s of sedesDe) {
    const codigo = await businessCodeDeTitular(s.id);
    empresas.get(s.cuentaPadreId!)!.sedes.push({ id: s.id, nombre: s.nombre, configurado: !!codigo, termina: codigo ? terminaEn(codigo) : '', terminales: terminales.filter((t) => t.sedeId === s.id && !esVirtual(t.serial)).length, canal: codigos.find((c) => c.userId === s.id)?.canal ?? 'datafono' });
  }
  const propias = await comisionesPropias([...empresas.keys()]);
  for (const [id, e] of empresas) e.comisionPropia = propias.get(id) ?? null;
  res.json({
    ok: true,
    urlPublica: !!urlPublicaApi(),
    // Dirección que se registra en la consola de Kushki (Desarrolladores > Webhooks) para recibir las ventas del datáfono
    urlWebhook: urlPublicaApi() ? `${urlPublicaApi()}/api/datafonos/webhooks/tarjeta-presente` : null,
    empresas: [...empresas.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)),
    terminales: terminales.map((t) => ({
      id: t.id, serial: t.serial, alias: t.alias, modelo: t.modelo, activo: t.activo, virtual: esVirtual(t.serial),
      titularId: t.titularId, titular: t.titular.nombre, sedeId: t.sedeId, sede: t.sede?.nombre ?? null, cobros: t._count.cobros,
    })),
  });
});

// PUT /api/datafonos/admin/empresas/:titularId/business-code  → guarda (o reemplaza) el Business-Code de Kushki One de la empresa
// DELETE /api/datafonos/admin/empresas/:titularId/business-code
// Es el Private Merchant ID de la Branch de card present de esa empresa. Se guarda cifrado y no se vuelve a mostrar.
const credencialesSchema = z.object({
  // Opcional: solo sirve para mandar órdenes al aparato desde TrendPay (ya no se usa)
  businessCode: z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/, 'El Business-Code solo lleva letras, números, guion y guion bajo (8 a 128 caracteres)').optional(),
  // La "Webhook signature" de la consola de Kushki (Desarrolladores > Webhooks): con ella se comprueba que cada aviso viene de Kushki
  webhookSecret: z.string().trim().regex(/^\S{8,300}$/, 'La firma de webhooks no puede tener espacios (8 a 300 caracteres)').optional(),
  // datafono = ventas de los datáfonos (card present); web = pagos en línea de la página web (card not present)
  canal: z.enum(['datafono', 'web']).optional(),
  // Llave privada de la credencial "Kushki One" (Branches de la cuenta card present): para preguntarle a cada datáfono por su serial
  kushkiOneCode: z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/, 'La llave Kushki One solo lleva letras, números, guion y guion bajo (8 a 128 caracteres)').optional(),
}).refine((d) => d.businessCode !== undefined || d.webhookSecret !== undefined || d.canal !== undefined || d.kushkiOneCode !== undefined, { message: 'Envía la firma de webhooks, la llave privada, la llave Kushki One o el canal' });

async function empresaValida(titularId: string) {
  const u = await prisma.user.findUnique({ where: { id: titularId }, select: { id: true, rol: true, cuentaPadreId: true, eliminadoAt: true } });
  return u && u.rol === 'usuario' && !u.cuentaPadreId && !u.eliminadoAt ? u : null;
}

// Una cuenta que puede tener su propia llave de Kushki: una empresa (cuenta principal) o una de sus sedes
async function duenoDeLlaveValido(id: string) {
  const u = await prisma.user.findUnique({ where: { id }, select: { id: true, rol: true, cuentaPadreId: true, eliminadoAt: true, cuentaPadre: { select: { rol: true, eliminadoAt: true, cuentaPadreId: true } } } });
  if (!u || u.rol !== 'usuario' || u.eliminadoAt) return null;
  if (!u.cuentaPadreId) return u;
  return u.cuentaPadre && u.cuentaPadre.rol === 'usuario' && !u.cuentaPadre.eliminadoAt && !u.cuentaPadre.cuentaPadreId ? u : null;
}

router.put('/admin/empresas/:titularId/business-code', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = credencialesSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: parse.error.errors[0].message });
  const dueno = await duenoDeLlaveValido(req.params.titularId);
  if (!dueno) return res.status(404).json({ ok: false, mensaje: 'Cuenta no encontrada' });
  const { businessCode, webhookSecret, canal, kushkiOneCode } = parse.data;
  // La firma de los avisos es de la cuenta de Kushki de la empresa, no de cada tienda
  if (dueno.cuentaPadreId && webhookSecret !== undefined) return res.status(400).json({ ok: false, mensaje: 'La firma de webhooks se guarda en la cuenta principal de la empresa; en una tienda solo va su llave privada' });
  // La llave Kushki One firma lo que se le manda a los datáfonos de la empresa: va en la cuenta principal
  if (dueno.cuentaPadreId && kushkiOneCode !== undefined) return res.status(400).json({ ok: false, mensaje: 'La llave Kushki One se guarda en la cuenta principal de la empresa' });
  // Cambiar solo el canal de una llave que ya existe (sin volver a escribirla)
  if (canal !== undefined && businessCode === undefined && webhookSecret === undefined && kushkiOneCode === undefined) {
    const existente = await prisma.comercioKushkiOne.findUnique({ where: { userId: req.params.titularId }, select: { businessCodeCif: true } });
    if (!existente?.businessCodeCif) return res.status(400).json({ ok: false, mensaje: 'Esta cuenta todavía no tiene llave guardada: escríbela para asignarle el canal' });
  }
  if (dueno.cuentaPadreId && businessCode === undefined && canal === undefined) return res.status(400).json({ ok: false, mensaje: 'Envía la llave privada de la tienda' });
  const cambios = {
    ...(businessCode !== undefined ? { businessCodeCif: encrypt(businessCode) } : {}),
    ...(webhookSecret !== undefined ? { webhookSecretCif: encrypt(webhookSecret) } : {}),
    ...(canal !== undefined ? { canal } : {}),
    ...(kushkiOneCode !== undefined ? { kushkiOneCodeCif: encrypt(kushkiOneCode) } : {}),
  };
  await prisma.comercioKushkiOne.upsert({ where: { userId: req.params.titularId }, create: { userId: req.params.titularId, ...cambios }, update: { ...cambios, activo: true } });
  // La auditoría guarda solo qué se cambió y el final del código, nunca el valor
  await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'GUARDAR_BUSINESS_CODE_KUSHKI_ONE', tabla: 'comercios_kushki_one', registroId: req.params.titularId, ip: req.ip, datos: { businessCode: businessCode ? terminaEn(businessCode) : undefined, firmaWebhooks: webhookSecret ? 'actualizada' : undefined, canal, kushkiOne: kushkiOneCode ? terminaEn(kushkiOneCode) : undefined } } }).catch(() => {});
  res.json({ ok: true, termina: businessCode ? terminaEn(businessCode) : undefined, firma: webhookSecret !== undefined, kushkiOne: kushkiOneCode !== undefined });
});

// POST /api/datafonos/admin/empresas/:titularId/sincronizar  → trae ahora las ventas del datáfono desde Kushki (sin esperar los 2 minutos)
// Con { desde: <fecha> } vuelve a mirar desde esa fecha (las ventas ya reflejadas no se duplican).
router.post('/admin/empresas/:titularId/sincronizar', authenticate, requireAdmin, async (req: Request, res: Response) => {
  if (!(await duenoDeLlaveValido(req.params.titularId))) return res.status(404).json({ ok: false, mensaje: 'Cuenta no encontrada' });
  const desde = typeof req.body?.desde === 'string' ? Date.parse(req.body.desde) : undefined;
  if (req.body?.desde !== undefined && (desde === undefined || Number.isNaN(desde))) return res.status(400).json({ ok: false, mensaje: 'La fecha "desde" no es válida' });
  try {
    res.json({ ok: true, resumen: await sincronizarEmpresa(req.params.titularId, { desdeMs: desde, detalle: req.body?.detalle === true }) });
  } catch (err: any) {
    let mensaje = err instanceof KushkiError ? descripcionDeError(err) : 'No se pudo sincronizar con Kushki';
    if (err instanceof KushkiError && (err.status === 401 || err.status === 403)) {
      // Kushki rechazó la llave: se dice en claro y se muestra lo que Kushki contestó (sin llaves), para saber qué revisar
      const cuerpo = typeof err.respuesta === 'string' ? err.respuesta : err.respuesta ? JSON.stringify(err.respuesta) : '';
      const generico = /^Request failed with status code/.test(err.message);
      mensaje = `${mensaje} · Kushki rechazó la llave privada de esta cuenta (${err.status})${generico && cuerpo ? ` · respuesta de Kushki: ${cuerpo.slice(0, 200)}` : ''}. Revisa en la consola de Kushki que la llave del Branch de datáfonos siga vigente y vuelve a guardarla con "Asignar".`;
    }
    logger.warn('Sincronización manual de ventas de datáfono fallida', { err: err.message, status: err.status, respuesta: err instanceof KushkiError ? err.respuesta : undefined });
    res.status(502).json({ ok: false, mensaje });
  }
});

// POST /api/datafonos/admin/empresas/:titularId/identificar-datafonos  { dias?: 1..60 (7 por defecto) }
// Le pregunta a cada datáfono registrado de la empresa (por su serial) qué ventas hizo y pasa a su datáfono y a su tienda las ventas
// que estaban "sin identificar". No mueve dinero. Con el id de una tienda se revisa toda su empresa.
router.post('/admin/empresas/:titularId/identificar-datafonos', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const cuenta = await prisma.user.findUnique({ where: { id: req.params.titularId }, select: { id: true, cuentaPadreId: true } });
  if (!cuenta) return res.status(404).json({ ok: false, mensaje: 'Cuenta no encontrada' });
  const dias = req.body?.dias === undefined ? 7 : Number(req.body.dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 60) return res.status(400).json({ ok: false, mensaje: 'Los días deben ser un número entre 1 y 60' });
  try {
    const resumen = await identificarDatafonos(cuenta.cuentaPadreId ?? cuenta.id, Date.now() - dias * 86_400_000);
    res.json({ ok: true, resumen });
  } catch (err: any) {
    logger.warn('Identificación de datáfonos fallida', { err: err.message });
    res.status(502).json({ ok: false, mensaje: err instanceof KushkiError ? descripcionDeError(err) : 'No se pudo consultar a Kushki' });
  }
});

// POST /api/datafonos/admin/empresas/:cuentaId/importar-ventas  (multipart: archivo = reporte .csv de la consola de Kushki)
// Refleja ventas y anulaciones que ya ocurrieron, en la cuenta elegida (una empresa o una tienda). El archivo dice qué filas son de
// datáfono y cuáles de la página web. Se puede repetir sin riesgo: cada ticket se registra una sola vez.
router.post('/admin/empresas/:titularId/importar-ventas', authenticate, requireAdmin, subidaCsv.single('archivo'), async (req: Request, res: Response) => {
  if (!(await duenoDeLlaveValido(req.params.titularId))) return res.status(404).json({ ok: false, mensaje: 'Cuenta no encontrada' });
  if (!req.file) return res.status(400).json({ ok: false, mensaje: 'Adjunta el archivo .csv de Kushki' });
  const pct = req.body?.comisionPct === undefined || req.body.comisionPct === '' ? undefined : Number(req.body.comisionPct);
  if (pct !== undefined && (!Number.isFinite(pct) || pct < 0 || pct > 20)) return res.status(400).json({ ok: false, mensaje: 'La comisión debe estar entre 0% y 20%' });
  try {
    const resumen = await importarVentasCsv(req.params.titularId, req.file.buffer.toString('utf8'), { comisionPct: pct });
    if (resumen.filas === 0) return res.status(400).json({ ok: false, mensaje: 'El archivo está vacío o no tiene el formato del reporte de Kushki (columnas separadas por "|")' });
    await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'IMPORTAR_VENTAS_KUSHKI', tabla: 'cobros_datafono', registroId: req.params.titularId, ip: req.ip, datos: { ...resumen, comisionPct: pct ?? 'vigente' } } }).catch(() => {});
    res.json({ ok: true, resumen });
  } catch (err: any) {
    logger.error('No se pudo importar el reporte de Kushki', { err: err.message });
    res.status(500).json({ ok: false, mensaje: 'No se pudo importar el archivo' });
  }
});

router.delete('/admin/empresas/:titularId/business-code', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const pendientes = await prisma.cobroDatafono.count({ where: { terminal: { OR: [{ titularId: req.params.titularId }, { sedeId: req.params.titularId }] }, estado: { in: ['pendiente', 'reembolsando'] } } });
  if (pendientes > 0) return res.status(409).json({ ok: false, mensaje: `Esta empresa tiene ${pendientes} cobro(s) en curso que necesitan ese código. Espera a que terminen` });
  // ?solo=llave: quita solo la llave privada (deja de leer las ventas con ella) y conserva la llave Kushki One y la firma de webhooks
  if (req.query.solo === 'llave') {
    const r = await prisma.comercioKushkiOne.updateMany({ where: { userId: req.params.titularId, businessCodeCif: { not: null } }, data: { businessCodeCif: null } });
    if (r.count === 0) return res.status(404).json({ ok: false, mensaje: 'Esta cuenta no tiene llave privada guardada' });
    await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'QUITAR_LLAVE_PRIVADA_KUSHKI_ONE', tabla: 'comercios_kushki_one', registroId: req.params.titularId, ip: req.ip } }).catch(() => {});
    return res.json({ ok: true });
  }
  const r = await prisma.comercioKushkiOne.deleteMany({ where: { userId: req.params.titularId } });
  if (r.count === 0) return res.status(404).json({ ok: false, mensaje: 'Esta empresa no tiene Business-Code guardado' });
  await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'QUITAR_BUSINESS_CODE_KUSHKI_ONE', tabla: 'comercios_kushki_one', registroId: req.params.titularId, ip: req.ip } }).catch(() => {});
  res.json({ ok: true });
});

// POST /api/datafonos/admin/terminales
router.post('/admin/terminales', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = terminalSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: parse.error.errors[0].message });
  const { serial, alias, modelo, titularId, sedeId } = parse.data;

  const titular = await prisma.user.findUnique({ where: { id: titularId }, select: { cuentaPadreId: true, rol: true } });
  if (!titular || titular.cuentaPadreId || titular.rol !== 'usuario') {
    return res.status(400).json({ ok: false, mensaje: 'La empresa elegida no existe o es una sede (los datáfonos van en la cuenta padre)' });
  }
  const errorSede = await validarSede(titularId, sedeId);
  if (errorSede) return res.status(400).json({ ok: false, mensaje: errorSede });

  try {
    const t = await prisma.terminalKushki.create({ data: { serial, alias, modelo: modelo ?? 'Sunmi P3', titularId, sedeId: sedeId ?? null } });
    await auditar(req, 'CREAR_TERMINAL_KUSHKI', t.id, { serial, alias, titularId, sedeId: sedeId ?? null });
    res.status(201).json({ ok: true, id: t.id });
  } catch (err: any) {
    if (err.code === 'P2002') return res.status(409).json({ ok: false, mensaje: 'Ya existe un datáfono con ese serial' });
    throw err;
  }
});

// POST /api/datafonos/admin/terminales/:id/probar  → comprueba la conexión con el terminal sin mover dinero
router.post('/admin/terminales/:id/probar', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const terminal = await prisma.terminalKushki.findUnique({ where: { id: req.params.id } });
  if (!terminal) return res.status(404).json({ ok: false, mensaje: 'Datáfono no encontrado' });
  try {
    const info = await infoTerminal(terminal.serial);
    res.json({ ok: true, conectado: true, ...info });
  } catch (err: any) {
    const mensaje = err instanceof KushkiError ? descripcionDeError(err) : 'No se pudo consultar al terminal';
    logger.warn('Prueba de conexión con el datáfono fallida', { terminal: terminal.serial, err: err.message, codigo: err.codigo, status: err.status });
    // 200 con conectado:false: la prueba se hizo; el resultado es que no hubo conexión (y el motivo)
    res.json({ ok: true, conectado: false, mensaje });
  }
});

// PUT /api/datafonos/admin/terminales/:id
const editarSchema = z.object({
  alias: z.string().trim().min(2).max(60).optional(),
  modelo: z.string().trim().min(2).max(40).optional(),
  sedeId: z.string().uuid().nullable().optional(),
  activo: z.boolean().optional(),
});

router.put('/admin/terminales/:id', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = editarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: parse.error.errors[0].message });
  const actual = await prisma.terminalKushki.findUnique({ where: { id: req.params.id } });
  if (!actual) return res.status(404).json({ ok: false, mensaje: 'Datáfono no encontrado' });

  if (parse.data.sedeId !== undefined) {
    const errorSede = await validarSede(actual.titularId, parse.data.sedeId);
    if (errorSede) return res.status(400).json({ ok: false, mensaje: errorSede });
  }
  await prisma.terminalKushki.update({ where: { id: actual.id }, data: parse.data });
  await auditar(req, 'EDITAR_TERMINAL_KUSHKI', actual.id, { serial: actual.serial, cambios: parse.data });
  res.json({ ok: true });
});

// GET/PUT /api/datafonos/admin/config  → comisión de TrendPay sobre los cobros con datáfono (0 = sin comisión)
router.get('/admin/config', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  res.json({ ok: true, comisionPct: await comisionDatafonoPct(), comisionFija: await comisionFijaPesos() });
});

router.put('/admin/config', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = z.object({ comisionPct: z.number().min(0).max(20) }).safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'La comisión debe estar entre 0% y 20%' });
  const anterior = await comisionDatafonoPct();
  await guardarComisionDatafonoPct(parse.data.comisionPct);
  await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'CAMBIAR_COMISION_DATAFONO', tabla: 'configs', registroId: 'comision_datafono_pct', ip: req.ip, datos: { antes: anterior, despues: parse.data.comisionPct } } }).catch(() => {});
  res.json({ ok: true, comisionPct: parse.data.comisionPct });
});

// PUT /api/datafonos/admin/empresas/:titularId/comision  { comisionPct: 0-20 | null }  → comisión de datáfonos propia de esa empresa
// (null = vuelve a usar la general). Aplica a las ventas nuevas; las ya registradas no cambian.
router.put('/admin/empresas/:titularId/comision', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = z.object({ comisionPct: z.number().min(0).max(20).nullable() }).safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'La comisión debe estar entre 0% y 20% (o vacía para usar la general)' });
  if (!(await empresaValida(req.params.titularId))) return res.status(404).json({ ok: false, mensaje: 'Empresa no encontrada' });
  const anterior = (await comisionesPropias([req.params.titularId])).get(req.params.titularId) ?? null;
  await guardarComisionDatafonoEmpresa(req.params.titularId, parse.data.comisionPct);
  await prisma.auditLog.create({ data: { userId: req.user!.id, accion: 'CAMBIAR_COMISION_DATAFONO_EMPRESA', tabla: 'configs', registroId: req.params.titularId, ip: req.ip, datos: { antes: anterior ?? 'general', despues: parse.data.comisionPct ?? 'general' } } }).catch(() => {});
  res.json({ ok: true, comisionPropia: parse.data.comisionPct, efectiva: await comisionDatafonoDeEmpresa(req.params.titularId) });
});

// ══ Cambiar la comisión de las ventas de datáfono / pago web que ya se hicieron ══
// GET  /api/datafonos/admin/recalcular-comision?desde=AAAA-MM-DD&hasta=AAAA-MM-DD[&titularId=…][&pct=3.5&fija=450]
//   VISTA PREVIA (solo lectura): qué pasaría con la comisión de esas ventas con otra tarifa (por defecto, la vigente). Sin `titularId`
//   cuenta todas las empresas. `diferencia` > 0 = la empresa recibiría MÁS.
// POST /api/datafonos/admin/recalcular-comision  { desde, hasta, titularId?, pct, fija, confirmar: true }
//   APLICA el cambio: cada venta pasa a la tarifa nueva una sola vez y la diferencia se suma o resta a la billetera con un ajuste.
const recalculoSchema = z.object({
  desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  titularId: z.string().min(1).optional(),
  pct: z.coerce.number().min(0).max(20).optional(), fija: z.coerce.number().min(0).max(100_000).optional(),
});

function rangoDeRecalculo(d: { desde: string; hasta: string }): { desde: Date; hasta: Date } | null {
  const desde = new Date(`${d.desde}T00:00:00-05:00`); // hora de Colombia
  const hasta = new Date(`${d.hasta}T23:59:59.999-05:00`);
  return Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime()) || desde > hasta ? null : { desde, hasta };
}

router.get('/admin/recalcular-comision', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = recalculoSchema.safeParse(req.query);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Indica las fechas (desde y hasta) y, si quieres, un % entre 0 y 20 y una parte fija entre 0 y 100.000' });
  const rango = rangoDeRecalculo(parse.data);
  if (!rango) return res.status(400).json({ ok: false, mensaje: 'El rango de fechas no es válido' });
  if (parse.data.titularId && !(await empresaValida(parse.data.titularId))) return res.status(404).json({ ok: false, mensaje: 'Empresa no encontrada' });

  const filas = await planRecalculo({ ...rango, titularId: parse.data.titularId, pct: parse.data.pct, fija: parse.data.fija });
  const tot = { ventas: filas.length, bruto: 0, comisionActual: 0, comisionNueva: 0, suben: 0, bajan: 0, iguales: 0 };
  const tarifas = new Map<string, number>();
  const empresas = new Map<string, { ventas: number; comisionActual: number; comisionNueva: number }>();
  for (const f of filas) {
    tot.bruto += f.monto; tot.comisionActual += f.comisionActual; tot.comisionNueva += f.comisionNueva;
    if (f.comisionNueva > f.comisionActual) tot.suben += 1; else if (f.comisionNueva < f.comisionActual) tot.bajan += 1; else tot.iguales += 1;
    const clave = `${f.pctActual}% + $${f.fijaActual}`;
    tarifas.set(clave, (tarifas.get(clave) ?? 0) + 1);
    const e = empresas.get(f.titularId) ?? { ventas: 0, comisionActual: 0, comisionNueva: 0 };
    e.ventas += 1; e.comisionActual += f.comisionActual; e.comisionNueva += f.comisionNueva;
    empresas.set(f.titularId, e);
  }
  const nombres = new Map((await prisma.user.findMany({ where: { id: { in: [...empresas.keys()] } }, select: { id: true, nombre: true } })).map((u) => [u.id, u.nombre]));
  res.json({
    ok: true, soloVistaPrevia: true, desde: parse.data.desde, hasta: parse.data.hasta,
    tarifaNueva: filas[0] ? { pct: filas[0].pctNuevo, fija: filas[0].fijaNueva } : { pct: parse.data.pct ?? await comisionDatafonoPct(), fija: parse.data.fija ?? await comisionFijaPesos() },
    ventas: tot.ventas, bruto: tot.bruto, comisionActual: tot.comisionActual, comisionNueva: tot.comisionNueva, diferencia: tot.comisionActual - tot.comisionNueva,
    netoActual: tot.bruto - tot.comisionActual, netoNuevo: tot.bruto - tot.comisionNueva,
    ventasQueSuben: tot.suben, ventasQueBajan: tot.bajan, ventasIguales: tot.iguales,
    tarifasActuales: [...tarifas.entries()].map(([tarifa, ventas]) => ({ tarifa, ventas })),
    porEmpresa: [...empresas.entries()].map(([titularId, e]) => ({ titularId, nombre: nombres.get(titularId) ?? titularId, ...e, diferencia: e.comisionActual - e.comisionNueva })),
  });
});

router.post('/admin/recalcular-comision', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const parse = recalculoSchema.extend({ pct: z.number().min(0).max(20), fija: z.number().min(0).max(100_000), confirmar: z.literal(true) }).safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Para aplicar el cambio indica las fechas, el % y la parte fija, y confirma' });
  const rango = rangoDeRecalculo(parse.data);
  if (!rango) return res.status(400).json({ ok: false, mensaje: 'El rango de fechas no es válido' });
  if (parse.data.titularId && !(await empresaValida(parse.data.titularId))) return res.status(404).json({ ok: false, mensaje: 'Empresa no encontrada' });

  const filas = await planRecalculo({ ...rango, titularId: parse.data.titularId, pct: parse.data.pct, fija: parse.data.fija });
  const resultados = await aplicarRecalculo(filas, { desde: parse.data.desde, hasta: parse.data.hasta, actorId: req.user!.id, ip: req.ip });
  const nombres = new Map((await prisma.user.findMany({ where: { id: { in: resultados.map((r) => r.titularId) } }, select: { id: true, nombre: true } })).map((u) => [u.id, u.nombre]));
  const empresas = resultados.map((r) => ({ ...r, nombre: nombres.get(r.titularId) ?? r.titularId }));
  res.json({
    ok: true, ventasActualizadas: empresas.reduce((s, e) => s + e.ventas, 0), diferenciaTotal: empresas.reduce((s, e) => s + e.diferencia, 0),
    empresas: empresas.filter((e) => e.ventas > 0 || e.error), conError: empresas.filter((e) => e.error).length,
  });
});

// GET /api/datafonos/admin/resumen?periodo=hoy|7d|mes  → ventas aprobadas por empresa, tienda y datáfono
router.get('/admin/resumen', authenticate, requireAdmin, async (req: Request, res: Response) => {
  const periodo = periodoDe(req);
  const desde = inicioDePeriodo(periodo);
  res.json({ ok: true, periodo, desde, ...(await resumenDeCobros({ terminal: { titular: { esDemo: false } } }, desde)) });
});

// GET /api/datafonos/admin/cobros  → últimos cobros de todos los datáfonos
router.get('/admin/cobros', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  const cobros = await prisma.cobroDatafono.findMany({
    where: { terminal: { titular: { esDemo: false } } },
    include: { terminal: { include: { titular: { select: { nombre: true } } } }, user: { select: { nombre: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({
    ok: true,
    cobros: cobros.map((c) => ({
      id: c.id, estado: c.estado, estadoTerminal: c.estadoTerminal, detalle: c.detalle, monto: Number(c.monto), comisionPct: Number(c.comisionPct), comisionFija: Number(c.comisionFija),
      terminal: c.terminal.alias, empresa: c.terminal.titular.nombre, cajero: c.origen === 'terminal' ? 'En el datáfono' : c.user.nombre, tipo: c.tipo, origen: c.origen, ticketNumber: c.ticketNumber, creado: c.createdAt,
    })),
  });
});

export default router;
