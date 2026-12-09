import { Prisma } from '@prisma/client';
import type { TerminalKushki } from '@prisma/client';
import { prisma } from '../index';
import { logger } from './logger';
import { transaccionesDelTerminal } from './kushkiOne';

// ══════════════════════════════════════
// IDENTIFICAR EN QUÉ DATÁFONO SE HIZO CADA VENTA
// ══════════════════════════════════════
// La consulta de ventas de la empresa (pos-analytics) no dice en qué aparato se hizo cada venta, así que esas ventas quedan en un
// datáfono "sin identificar". Kushki One sí permite preguntarle a CADA datáfono, por su serial, qué transacciones hizo. Aquí se le
// pregunta a cada datáfono registrado de la empresa y cada venta "sin identificar" cuyo ticket (o referencia) aparezca en un aparato
// pasa a ese datáfono y a su tienda. El dinero no se toca: el saldo, la comisión y el monto quedan igual; solo cambia a qué
// datáfono y a qué tienda pertenece el movimiento.

export const PREFIJO_SIN_IDENTIFICAR = 'SIN-IDENTIFICAR';
const MARGEN_MS = 10 * 60_000; // Kushki y TrendPay pueden no coincidir al segundo en la hora de la venta

export interface IdentificacionPorDatafono { alias: string; serial: string; transacciones: number; identificadas: number; error?: string }

export interface ResumenIdentificacion {
  pendientes: number;      // ventas y reembolsos "sin identificar" en el rango
  identificadas: number;   // las que se pasaron a su datáfono
  sinCoincidencia: number; // las que ningún datáfono registrado reconoce (p. ej. un aparato que todavía no está registrado)
  porDatafono: IdentificacionPorDatafono[];
  desde: string; hasta: string;
}

const clave = (v: unknown): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
};

// Lo que identifica una transacción de Kushki: el número de ticket y la referencia (cualquiera de las dos sirve para cruzar)
const clavesDeItem = (it: any): string[] =>
  [it?.ticket_number, it?.ticketNumber, it?.transaction_reference, it?.transactionReference, it?.transaction_id]
    .map(clave).filter((c): c is string => !!c);

// Mueve una venta (o reembolso) y su movimiento de billetera al datáfono correcto, y a la tienda de ese datáfono
export async function pasarAlDatafono(cobroId: string, terminal: TerminalKushki, identificadoPor = 'consulta_por_datafono'): Promise<void> {
  const userId = terminal.sedeId ?? terminal.titularId;
  await prisma.$transaction(async (tx) => {
    await tx.cobroDatafono.update({ where: { id: cobroId }, data: { terminalId: terminal.id, userId } });
    const movimientos = await tx.transaction.findMany({
      where: { categoria: { in: ['datafono', 'reembolso_datafono'] }, metadata: { path: ['cobroId'], equals: cobroId } },
      select: { id: true, categoria: true, metadata: true },
    });
    for (const m of movimientos) {
      const meta = m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata) ? (m.metadata as Prisma.JsonObject) : {};
      await tx.transaction.update({
        where: { id: m.id },
        data: {
          userId, sedeId: terminal.sedeId,
          descripcion: m.categoria === 'reembolso_datafono' ? `Reembolso de cobro con datáfono · ${terminal.alias}` : `Cobro con datáfono · ${terminal.alias}`,
          metadata: { ...meta, terminal: terminal.serial, identificadoPor } as Prisma.InputJsonObject,
        },
      });
    }
  });
}

// Revisa las ventas "sin identificar" de una empresa hechas entre desdeMs y hastaMs y las pasa a su datáfono si alguno las reconoce
export async function identificarDatafonos(titularId: string, desdeMs: number, hastaMs: number = Date.now()): Promise<ResumenIdentificacion> {
  const resumen: ResumenIdentificacion = {
    pendientes: 0, identificadas: 0, sinCoincidencia: 0, porDatafono: [],
    desde: new Date(desdeMs).toISOString(), hasta: new Date(hastaMs).toISOString(),
  };

  const pendientes = await prisma.cobroDatafono.findMany({
    where: {
      origen: 'terminal',
      createdAt: { gte: new Date(desdeMs), lte: new Date(hastaMs) },
      terminal: { titularId, serial: { startsWith: PREFIJO_SIN_IDENTIFICAR } },
    },
    select: { id: true, ticketNumber: true, transactionReference: true, clientTransactionId: true, createdAt: true },
  });
  resumen.pendientes = pendientes.length;
  if (pendientes.length === 0) return resumen;

  const terminales = await prisma.terminalKushki.findMany({
    where: { titularId, activo: true, NOT: [{ modelo: 'WEB' }, { serial: { startsWith: PREFIJO_SIN_IDENTIFICAR } }] },
    orderBy: { alias: 'asc' },
  });
  if (terminales.length === 0) { resumen.sinCoincidencia = pendientes.length; return resumen; }

  // Solo se le pregunta a Kushki por el rato en que hubo ventas pendientes (con un margen)
  const fechas = pendientes.map((p) => p.createdAt.getTime());
  const consultaDesde = Math.min(...fechas) - MARGEN_MS;
  const consultaHasta = Math.min(Math.max(...fechas) + MARGEN_MS, Date.now());

  // Cada datáfono por separado: uno apagado o que falle no frena a los demás
  const deCadaUno = await Promise.allSettled(terminales.map((t) => transaccionesDelTerminal(t.serial, consultaDesde, consultaHasta)));
  const dueno = new Map<string, TerminalKushki>();
  const porSerial = new Map<string, IdentificacionPorDatafono>();
  terminales.forEach((t, i) => {
    const r = deCadaUno[i];
    const fila: IdentificacionPorDatafono = { alias: t.alias, serial: t.serial, transacciones: 0, identificadas: 0 };
    if (r.status === 'fulfilled') {
      fila.transacciones = r.value.length;
      for (const it of r.value) for (const c of clavesDeItem(it)) if (!dueno.has(c)) dueno.set(c, t);
    } else {
      fila.error = String(r.reason?.message ?? r.reason ?? 'error').slice(0, 200);
    }
    porSerial.set(t.serial, fila);
    resumen.porDatafono.push(fila);
  });

  for (const p of pendientes) {
    const claves = [p.ticketNumber, p.transactionReference, p.clientTransactionId?.replace(/^terminal:/, '')].map(clave).filter((c): c is string => !!c);
    const terminal = claves.map((c) => dueno.get(c)).find((t): t is TerminalKushki => !!t);
    if (!terminal) { resumen.sinCoincidencia += 1; continue; }
    try {
      await pasarAlDatafono(p.id, terminal);
      resumen.identificadas += 1;
      porSerial.get(terminal.serial)!.identificadas += 1;
    } catch (err: any) {
      resumen.sinCoincidencia += 1;
      logger.error('No se pudo pasar una venta a su datáfono', { cobroId: p.id, err: err.message });
    }
  }

  if (resumen.identificadas > 0) logger.info('Ventas de datáfono identificadas por serial', { titularId, identificadas: resumen.identificadas, pendientes: resumen.pendientes });
  return resumen;
}

// ── Automático: después de cada sincronización, las ventas "sin identificar" de los últimos 2 días ──
// A una misma empresa se le pregunta como mucho cada 10 minutos (son varias consultas a Kushki, una por datáfono).
const VENTANA_AUTOMATICA_MS = 2 * 86_400_000;
const CADA_MS = 10 * 60_000;
const ultimaRevision = new Map<string, number>();

export async function identificarPendientesDeTodas(): Promise<void> {
  const ahora = Date.now();
  const empresas = await prisma.terminalKushki.findMany({
    where: { serial: { startsWith: PREFIJO_SIN_IDENTIFICAR }, cobros: { some: { origen: 'terminal', createdAt: { gte: new Date(ahora - VENTANA_AUTOMATICA_MS) } } } },
    select: { titularId: true }, distinct: ['titularId'],
  });
  for (const { titularId } of empresas) {
    if (ahora - (ultimaRevision.get(titularId) ?? 0) < CADA_MS) continue;
    ultimaRevision.set(titularId, ahora);
    try {
      await identificarDatafonos(titularId, ahora - VENTANA_AUTOMATICA_MS, ahora);
    } catch (err: any) {
      logger.warn('No se pudo identificar el datáfono de las ventas de una empresa', { titularId, err: err.message });
    }
  }
}
