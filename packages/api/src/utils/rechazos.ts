import { prisma } from '../index';

// ══════════════════════════════════════
// RECHAZOS Y POSIBLES COBROS DOBLES DE LAS CONSIGNACIONES (QR Bre-B, PSE, tarjeta)
// ══════════════════════════════════════
// Para que cada empresa (y cada tienda, lo suyo) vea:
//  - las consignaciones rechazadas: QR cancelado o vencido, PSE o tarjeta rechazados por el banco;
//  - las que se pagaron DESPUÉS de cancelar el QR (TrendPay las acredita igual, porque el dinero ya llegó);
//  - los posibles cobros dobles: dos o más pagos acreditados del mismo valor, en la misma tienda, con pocos minutos de diferencia.
//    Suele pasar cuando el QR se ve "rechazado" o se cancela, se genera otro y el comprador paga los dos.

export const MINUTOS_COBRO_DOBLE = 30;

export interface PagoRevisado {
  id: string;
  metodo: string;
  estado: string;
  monto: number;
  createdAt: Date;
  ticket: string | null;
  referencia: string; // los últimos caracteres de la referencia, para reconocerlo con Kushki o el banco
  tienda: string;
  motivo: string | null;
  causa: string | null; // cancelado_tienda | vencido | rechazado_kushki (null en los rechazos de antes de guardarla)
  segundosEnPantalla: number | null; // cuánto duró el QR desde que se generó hasta que se canceló, venció o se rechazó
  pagadoTrasCancelar: boolean;
}

export function motivoDe(metodo: string, causa: string | null, estadoKushki: string | null): string {
  if (causa === 'cancelado_tienda') return 'La tienda canceló el QR';
  if (causa === 'vencido') return 'Se venció el QR (10 minutos) sin pago';
  if (causa === 'rechazado_kushki') return `Rechazado por Kushki o el banco${estadoKushki ? ` (${estadoKushki})` : ''}`;
  if (metodo === 'breb') return 'QR cancelado o vencido sin pago';
  if (metodo === 'pse') return 'Rechazado o no terminado en el banco (PSE)';
  return 'Tarjeta rechazada';
}

export async function rechazosDe(userIds: string[], fecha: { gte?: Date; lt?: Date }) {
  const pagos = await prisma.kushkiPayment.findMany({
    where: { userId: { in: userIds }, estado: { in: ['rechazado', 'completado'] }, createdAt: fecha },
    orderBy: { createdAt: 'desc' },
    take: 3000,
    include: { user: { select: { nombre: true } } },
  });

  // Cuáles de los acreditados se pagaron después de cancelar el QR: lo dice el movimiento que los acreditó
  const tardios = await prisma.transaction.findMany({
    where: { categoria: 'consigna', descripcion: { contains: 'después de cancelar' }, createdAt: { gte: fecha.gte ?? new Date(0) }, userId: { in: userIds } },
    select: { metadata: true },
  });
  const refsTardias = new Set(tardios.map((t) => (t.metadata as { referencia?: string } | null)?.referencia).filter(Boolean));

  const revisar = (p: (typeof pagos)[number]): PagoRevisado => ({
    id: p.id, metodo: p.metodo, estado: p.estado, monto: Number(p.monto), createdAt: p.createdAt, ticket: p.ticketNumber,
    referencia: p.reference.slice(-8).toUpperCase(), tienda: p.user.nombre,
    motivo: p.estado === 'rechazado' ? motivoDe(p.metodo, p.motivoRechazo, p.estadoKushkiRechazo) : null,
    causa: p.estado === 'rechazado' ? p.motivoRechazo : null,
    segundosEnPantalla: p.estado === 'rechazado' && p.rechazadoAt ? Math.round((p.rechazadoAt.getTime() - p.createdAt.getTime()) / 1000) : null,
    pagadoTrasCancelar: refsTardias.has(p.reference),
  });

  // Ventas con tarjeta rechazadas en el datáfono o en la página web (Kushki las reporta; no movieron plata)
  const tarjetas = await prisma.cobroDatafono.findMany({
    where: { userId: { in: userIds }, tipo: 'cobro', estado: 'rechazado', createdAt: fecha },
    orderBy: { createdAt: 'desc' },
    take: 3000,
    include: { user: { select: { nombre: true } }, terminal: { select: { modelo: true, serial: true, alias: true } } },
  });
  const tarjetasRechazadas: PagoRevisado[] = tarjetas.map((c) => {
    const web = c.terminal.modelo === 'WEB';
    const sinIdentificar = c.terminal.serial.startsWith('SIN-IDENTIFICAR');
    return {
      id: c.id, metodo: web ? 'web' : 'datafono', estado: 'rechazado', monto: Number(c.monto), createdAt: c.createdAt, ticket: c.ticketNumber,
      referencia: (c.transactionReference ?? c.id).slice(-8).toUpperCase(),
      tienda: web || sinIdentificar ? c.user.nombre : `${c.user.nombre} · ${c.terminal.alias}`,
      motivo: `${web ? 'Pago rechazado' : 'Tarjeta rechazada'} por el banco${c.detalle ? ` (${c.detalle})` : ''}`,
      causa: 'tarjeta_rechazada', segundosEnPantalla: null, pagadoTrasCancelar: false,
    };
  });

  const rechazados = [...pagos.filter((p) => p.estado === 'rechazado').map(revisar), ...tarjetasRechazadas]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const pagadosTrasCancelar = pagos.filter((p) => p.estado === 'completado' && refsTardias.has(p.reference)).map(revisar);

  // Posibles cobros dobles: pagos acreditados de la misma tienda y el mismo valor, cada uno a menos de MINUTOS_COBRO_DOBLE del anterior
  const acreditados = pagos.filter((p) => p.estado === 'completado').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const porClave = new Map<string, typeof acreditados>();
  for (const p of acreditados) {
    const clave = `${p.userId}|${Number(p.monto)}`;
    porClave.set(clave, [...(porClave.get(clave) ?? []), p]);
  }
  const posiblesDobles: { tienda: string; monto: number; pagos: PagoRevisado[] }[] = [];
  for (const lista of porClave.values()) {
    let grupo: typeof lista = [];
    const cerrar = () => { if (grupo.length > 1) posiblesDobles.push({ tienda: grupo[0].user.nombre, monto: Number(grupo[0].monto), pagos: grupo.map(revisar) }); };
    for (const p of lista) {
      const ultimo = grupo[grupo.length - 1];
      if (ultimo && p.createdAt.getTime() - ultimo.createdAt.getTime() > MINUTOS_COBRO_DOBLE * 60_000) { cerrar(); grupo = []; }
      grupo.push(p);
    }
    cerrar();
  }
  posiblesDobles.sort((a, b) => b.pagos[0].createdAt.getTime() - a.pagos[0].createdAt.getTime());

  return {
    rechazados,
    pagadosTrasCancelar,
    posiblesDobles,
    resumen: {
      rechazados: rechazados.length,
      montoRechazado: rechazados.reduce((s, p) => s + p.monto, 0),
      pagadosTrasCancelar: pagadosTrasCancelar.length,
      posiblesDobles: posiblesDobles.length,
      // Cuántos rechazos por cada causa (sin_dato = de antes de guardar la causa)
      porCausa: rechazados.reduce<Record<string, number>>((m, p) => { const c = p.causa ?? 'sin_dato'; m[c] = (m[c] ?? 0) + 1; return m; }, {}),
    },
  };
}
