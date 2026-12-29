import type { Prisma } from '@prisma/client';
import { prisma } from '../index';
import { filtroDeBusqueda, montoDeBusqueda, ticketDe } from './buscarTransacciones';
import { motivoDe } from './rechazos';
import { leerCliente, type ClienteWeb } from './clienteWeb';

// ══════════════════════════════════════
// TRANSACCIONES DEL PANEL DE ADMINISTRACIÓN, CON FILTROS COMBINADOS (fechas + tipo + estado + búsqueda)
// ══════════════════════════════════════
// Un cobro que no se completó no mueve plata, así que no tiene movimiento en `transactions`: quedó en kushki_payments (QR, PSE,
// tarjeta en línea) o en cobros_datafono (datáfono, página web, Smartlinks). Con `conIntentos` se juntan las tres fuentes para que
// "cobros QR rechazados del 19 al 21" se pueda responder desde una sola lista.

export const TIPOS_TX = ['qr', 'consigna', 'datafono', 'web', 'smartlink', 'retiro', 'envio', 'reembolso'] as const;
export type TipoTx = (typeof TIPOS_TX)[number];
export const ESTADOS_TX = ['exitosa', 'rechazada', 'pendiente'] as const;
export type EstadoTx = (typeof ESTADOS_TX)[number];

// "qr,datafono" → solo los valores conocidos
export function listaDe<T extends string>(valor: unknown, validos: readonly T[]): T[] {
  return typeof valor === 'string' ? validos.filter((v) => valor.split(',').includes(v)) : [];
}

// AAAA-MM-DD → las 00:00 de ese día en Colombia (UTC−5), corrido `masDias` días. Null si no es una fecha real.
export function diaDeColombia(valor: unknown, masDias = 0): Date | null {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const t = Date.parse(`${valor}T00:00:00.000Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== valor) return null;
  return new Date(t + masDias * 86_400_000 + 5 * 3_600_000);
}

const SMARTLINK = { descripcion: { startsWith: 'Pago por Smartlink' } };
const DONDE_TIPO: Record<TipoTx, Prisma.TransactionWhereInput> = {
  qr: { OR: [{ categoria: 'consigna', descripcion: { startsWith: 'Cobro Bre-B' } }, { categoria: 'cobro_qr' }] },
  consigna: { categoria: 'consigna', NOT: { descripcion: { startsWith: 'Cobro Bre-B' } } },
  datafono: { categoria: 'datafono' },
  web: { categoria: 'pago_web', NOT: SMARTLINK },
  smartlink: { categoria: 'pago_web', ...SMARTLINK },
  retiro: { categoria: 'retiro' },
  envio: { categoria: 'envio' },
  reembolso: { categoria: { startsWith: 'reembolso' } },
};
const DONDE_TERMINAL: Partial<Record<TipoTx, Prisma.TerminalKushkiWhereInput>> = {
  datafono: { modelo: { not: 'WEB' }, NOT: { serial: { startsWith: 'LINK-' } } },
  web: { modelo: 'WEB', NOT: { serial: { startsWith: 'LINK-' } } },
  smartlink: { serial: { startsWith: 'LINK-' } },
};
const ESTADOS_COBRO: Record<'rechazada' | 'pendiente', string[]> = {
  rechazada: ['rechazado', 'cancelado', 'expirado', 'error'],
  pendiente: ['pendiente', 'revision'],
};

export interface FiltrosTx {
  usuario: Prisma.UserWhereInput; // de quién (sin cuentas demo; de una empresa si se eligió)
  fecha: { gte?: Date; lt?: Date; lte?: Date };
  tipos: TipoTx[]; // vacío = todos
  estados: EstadoTx[]; // vacío = todos
  q: string;
  limite: number;
  conIntentos: boolean;
}

// El movimiento de un retiro rechazado conserva su estado original (la devolución es otro movimiento): aquí se muestra como rechazado
async function movimientosDeRetirosRechazados(usuario: Prisma.UserWhereInput): Promise<Set<string>> {
  const retiros = await prisma.withdrawal.findMany({ where: { status: 'rechazado', user: usuario }, select: { id: true } });
  if (!retiros.length) return new Set();
  const txs = await prisma.transaction.findMany({
    where: { categoria: 'retiro', OR: retiros.map((r) => ({ metadata: { path: ['withdrawalId'], equals: r.id } })) },
    select: { id: true },
  });
  return new Set(txs.map((t) => t.id));
}

const NOMBRE_METODO: Record<string, string> = { breb: 'Cobro Bre-B por QR', pse: 'Consignación PSE', tarjeta: 'Consignación con tarjeta' };
const MOTIVO_COBRO: Record<string, string> = { cancelado: 'Cobro cancelado', expirado: 'Se venció sin pago', error: 'No se pudo enviar al datáfono', rechazado: 'Rechazado por el banco', revision: 'En revisión', pendiente: 'Esperando el pago' };

export async function listarTransacciones(f: FiltrosTx) {
  const quiere = (e: EstadoTx) => !f.estados.length || f.estados.includes(e);
  const reversados = f.conIntentos ? await movimientosDeRetirosRechazados(f.usuario) : new Set<string>();
  const ids = [...reversados];

  const porEstado: Record<EstadoTx, Prisma.TransactionWhereInput> = {
    exitosa: { status: { in: ['exitosa', 'procesado'] }, id: { notIn: ids } },
    pendiente: { status: { in: ['pendiente', 'en_proceso'] }, id: { notIn: ids } },
    rechazada: { OR: [{ status: { startsWith: 'rechazad' } }, { id: { in: ids } }] },
  };
  const dondeTx: Prisma.TransactionWhereInput = {
    createdAt: f.fecha,
    wallet: { user: f.usuario },
    AND: [
      filtroDeBusqueda(f.q),
      ...(f.tipos.length ? [{ OR: f.tipos.map((t) => DONDE_TIPO[t]) }] : []),
      ...(f.estados.length ? [{ OR: f.estados.map((e) => porEstado[e]) }] : []),
    ],
  };

  // Cobros que no se completaron
  const q = f.q.trim();
  const monto = montoDeBusqueda(q);
  const contiene = { contains: q, mode: 'insensitive' as const };
  const sinCompletar = (['rechazada', 'pendiente'] as const).filter((e) => f.conIntentos && quiere(e));
  const metodos = !f.tipos.length ? null : [...(f.tipos.includes('qr') ? ['breb'] : []), ...(f.tipos.includes('consigna') ? ['pse', 'tarjeta'] : [])];
  const terminales = f.tipos.flatMap((t) => DONDE_TERMINAL[t] ?? []);

  const dondePago: Prisma.KushkiPaymentWhereInput | null = sinCompletar.length && (metodos === null || metodos.length) ? {
    user: f.usuario, createdAt: f.fecha, estado: { in: sinCompletar.map((e) => (e === 'rechazada' ? 'rechazado' : 'pendiente')) },
    ...(metodos ? { metodo: { in: metodos } } : {}),
    ...(q ? { OR: [{ reference: contiene }, { ticketNumber: contiene }, { user: { nombre: contiene } }, ...(monto ? [{ monto }] : [])] } : {}),
  } : null;
  const dondeCobro: Prisma.CobroDatafonoWhereInput | null = sinCompletar.length && (!f.tipos.length || terminales.length) ? {
    user: f.usuario, createdAt: f.fecha, tipo: 'cobro', estado: { in: sinCompletar.flatMap((e) => ESTADOS_COBRO[e]) },
    AND: [
      ...(terminales.length ? [{ terminal: { OR: terminales } }] : []),
      ...(q ? [{ OR: [{ transactionReference: contiene }, { ticketNumber: contiene }, { user: { nombre: contiene } }, { terminal: { alias: contiene } }, ...(monto ? [{ monto }] : [])] }] : []),
    ],
  } : null;

  const orden = { orderBy: { createdAt: 'desc' as const }, take: f.limite };
  const usuario = { select: { nombre: true, cedula: true } };
  const [txs, nTxs, pagos, nPagos, cobros, nCobros] = await Promise.all([
    prisma.transaction.findMany({ where: dondeTx, ...orden, include: { user: usuario } }),
    prisma.transaction.count({ where: dondeTx }),
    dondePago ? prisma.kushkiPayment.findMany({ where: dondePago, ...orden, include: { user: usuario } }) : [],
    dondePago ? prisma.kushkiPayment.count({ where: dondePago }) : 0,
    dondeCobro ? prisma.cobroDatafono.findMany({ where: dondeCobro, ...orden, include: { user: usuario, terminal: { select: { serial: true, modelo: true, alias: true } } } }) : [],
    dondeCobro ? prisma.cobroDatafono.count({ where: dondeCobro }) : 0,
  ]);

  // Quién pagó cada venta en línea (está en el cobro al que apunta el movimiento)
  const cobroDe = (t: (typeof txs)[number]) => (t.categoria === 'pago_web' ? (t.metadata as { cobroId?: string } | null)?.cobroId : undefined);
  const idsWeb = txs.map(cobroDe).filter((id): id is string => !!id);
  const clientes = new Map<string, ClienteWeb | null>();
  for (let i = 0; i < idsWeb.length; i += 1000) {
    const lote = await prisma.cobroDatafono.findMany({ where: { id: { in: idsWeb.slice(i, i + 1000) }, clienteCif: { not: null } }, select: { id: true, clienteCif: true } });
    for (const c of lote) clientes.set(c.id, leerCliente(c.clienteCif));
  }

  const filas = [
    ...txs.map((t) => ({
      id: t.id, comision_pct: Number(t.comisionPct), codigo: t.codigo, categoria: t.categoria, descripcion: t.descripcion,
      monto_neto: Number(t.montoNeto), monto_bruto: Number(t.montoBruto), comision_valor: Number(t.comisionValor),
      status: reversados.has(t.id) ? 'rechazada' : t.status, created_at: t.createdAt, usuario_nombre: t.user.nombre, usuario_cedula: t.user.cedula,
      ticket: ticketDe(t.metadata), sin_movimiento: false, motivo: null as string | null, cliente: clientes.get(cobroDe(t) ?? '') ?? null,
    })),
    // Intentos: el valor va en monto_bruto; monto_neto y comisión en 0 porque no movieron plata
    ...pagos.map((p) => ({
      id: p.id, comision_pct: 0, codigo: p.reference.slice(-8).toUpperCase(), categoria: 'consigna', descripcion: NOMBRE_METODO[p.metodo] ?? p.metodo,
      monto_neto: 0, monto_bruto: Number(p.monto), comision_valor: 0,
      status: p.estado === 'rechazado' ? 'rechazada' : 'pendiente', created_at: p.createdAt, usuario_nombre: p.user.nombre, usuario_cedula: p.user.cedula,
      ticket: p.ticketNumber, sin_movimiento: true, motivo: p.estado === 'rechazado' ? motivoDe(p.metodo, p.motivoRechazo, p.estadoKushkiRechazo) : 'Esperando el pago', cliente: null,
    })),
    ...cobros.map((c) => {
      const link = c.terminal.serial.startsWith('LINK-');
      const web = c.terminal.modelo === 'WEB';
      return {
        id: c.id, comision_pct: 0, codigo: (c.transactionReference ?? c.id).slice(-8).toUpperCase(), categoria: link || web ? 'pago_web' : 'datafono',
        descripcion: `${link ? 'Pago por Smartlink' : web ? 'Pago en la página web' : 'Cobro con datáfono'} · ${c.terminal.alias}`,
        monto_neto: 0, monto_bruto: Number(c.monto), comision_valor: 0,
        status: ESTADOS_COBRO.pendiente.includes(c.estado) ? 'pendiente' : 'rechazada', created_at: c.createdAt, usuario_nombre: c.user.nombre, usuario_cedula: c.user.cedula,
        ticket: c.ticketNumber, sin_movimiento: true, motivo: c.detalle ?? MOTIVO_COBRO[c.estado] ?? null, cliente: leerCliente(c.clienteCif),
      };
    }),
  ].sort((a, b) => b.created_at.getTime() - a.created_at.getTime()).slice(0, f.limite);

  return { transacciones: filas, total: nTxs + nPagos + nCobros };
}
