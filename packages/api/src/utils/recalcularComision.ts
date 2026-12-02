import { prisma } from '../index';
import { comisionDatafono, comisionFijaPesos } from './comision';
import { comisionDatafonoDeEmpresa } from './datafonos';
import { genCodigo } from './security';
import { logger } from './logger';

// Cambiar la comisión de ventas de datáfono / pago web que ya se hicieron. Primero se calcula un plan (vista previa, solo lectura)
// y, si un administrador lo confirma, se aplica: cada venta pasa a la tarifa nueva UNA sola vez (se "reclama" con un UPDATE
// condicional a la tarifa que tenía) y la diferencia se suma o resta a la billetera de la empresa con un movimiento de ajuste.

export interface FiltroRecalculo { titularId?: string; desde: Date; hasta: Date; pct?: number; fija?: number }

export interface FilaRecalculo {
  cobroId: string; clientTransactionId: string; titularId: string; monto: number;
  pctActual: number; fijaActual: number; comisionActual: number;
  pctNuevo: number; fijaNueva: number; comisionNueva: number;
}

// Ventas aprobadas (y las reembolsadas desde el datáfono, cuyo reembolso devolvió el monto completo y no depende de la comisión).
// Las reembolsadas desde TrendPay se dejan quietas: su reembolso descontó el neto con la comisión de entonces.
export async function planRecalculo(f: FiltroRecalculo): Promise<FilaRecalculo[]> {
  const cobros = await prisma.cobroDatafono.findMany({
    where: {
      tipo: 'cobro',
      createdAt: { gte: f.desde, lte: f.hasta },
      OR: [{ estado: 'aprobado' }, { estado: 'reembolsado', origen: 'terminal' }],
      ...(f.titularId ? { terminal: { titularId: f.titularId } } : {}),
    },
    select: { id: true, clientTransactionId: true, monto: true, comisionPct: true, comisionFija: true, terminal: { select: { titularId: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const fijaNueva = f.fija ?? await comisionFijaPesos();
  const pctPorEmpresa = new Map<string, number>();
  const pctDe = async (titularId: string) => {
    if (f.pct !== undefined) return f.pct;
    if (!pctPorEmpresa.has(titularId)) pctPorEmpresa.set(titularId, await comisionDatafonoDeEmpresa(titularId));
    return pctPorEmpresa.get(titularId)!;
  };
  const filas: FilaRecalculo[] = [];
  for (const c of cobros) {
    const monto = Number(c.monto);
    const pctActual = Number(c.comisionPct), fijaActual = Number(c.comisionFija);
    const pctNuevo = await pctDe(c.terminal.titularId);
    filas.push({
      cobroId: c.id, clientTransactionId: c.clientTransactionId, titularId: c.terminal.titularId, monto,
      pctActual, fijaActual, comisionActual: comisionDatafono(monto, pctActual, fijaActual),
      pctNuevo, fijaNueva, comisionNueva: comisionDatafono(monto, pctNuevo, fijaNueva),
    });
  }
  return filas;
}

export interface ResultadoEmpresa { titularId: string; ventas: number; diferencia: number; saldoDespues?: number; error?: string }

async function aplicarEmpresa(titularId: string, filas: FilaRecalculo[], contexto: { desde: string; hasta: string; actorId: string; ip?: string }): Promise<ResultadoEmpresa> {
  const cambian = filas.filter((f) => f.comisionActual !== f.comisionNueva);
  if (cambian.length === 0) return { titularId, ventas: 0, diferencia: 0 };
  const tarifa = `${cambian[0].pctNuevo}% + $${cambian[0].fijaNueva}`;

  return prisma.$transaction(async (tx): Promise<ResultadoEmpresa> => {
    const wallet = await tx.wallet.findUnique({ where: { userId: titularId } });
    if (!wallet) throw new Error('Billetera no encontrada');

    let diferencia = 0, ventas = 0;
    for (const f of cambian) {
      // Solo se toca si la venta sigue con la tarifa que se vio en el plan (así un segundo clic o dos administradores no duplican)
      const reclamo = await tx.cobroDatafono.updateMany({
        where: { id: f.cobroId, comisionPct: f.pctActual, comisionFija: f.fijaActual },
        data: { comisionPct: f.pctNuevo, comisionFija: f.fijaNueva },
      });
      if (reclamo.count === 0) continue;
      // El movimiento de esa venta en el historial muestra la comisión nueva
      await tx.transaction.updateMany({
        where: {
          categoria: { in: ['datafono', 'pago_web'] },
          OR: [{ metadata: { path: ['cobroId'], equals: f.cobroId } }, { metadata: { path: ['clientTransactionId'], equals: f.clientTransactionId } }],
        },
        data: { comisionPct: f.pctNuevo, comisionValor: f.comisionNueva, montoNeto: f.monto - f.comisionNueva },
      });
      diferencia += f.comisionActual - f.comisionNueva; // > 0: la empresa recibe más
      ventas += 1;
    }
    if (ventas === 0 || diferencia === 0) return { titularId, ventas, diferencia: 0 };

    const actualizada = await tx.wallet.update({ where: { id: wallet.id }, data: { saldo: { increment: diferencia } } });
    const saldoDespues = Number.parseFloat(actualizada.saldo.toString());
    // Si cobrar de más dejaría la billetera en negativo, no se aplica a esa empresa (se revierte todo lo suyo)
    if (saldoDespues < 0) throw new Error(`La billetera quedaría en ${saldoDespues} COP; no se aplicó. Revísalo con la empresa`);

    await tx.transaction.create({
      data: {
        walletId: wallet.id, userId: titularId, codigo: genCodigo('AJU'), categoria: 'ajuste',
        descripcion: `Ajuste de comisión de datáfono: tarifa ${tarifa} aplicada a ${ventas} ventas anteriores`,
        montoBruto: Math.abs(diferencia), comisionPct: 0, comisionValor: 0, montoNeto: diferencia,
        saldoAntes: saldoDespues - diferencia, saldoDespues, status: 'exitosa',
        metadata: { tipo: 'ajuste_comision_datafono', tarifa, ventas, desde: contexto.desde, hasta: contexto.hasta, aplicadoPor: contexto.actorId },
      },
    });
    await tx.notification.create({
      data: {
        userId: titularId, tipo: diferencia > 0 ? 'ok' : 'warn', titulo: 'Ajuste de comisión de datáfono',
        mensaje: `Se aplicó la tarifa ${tarifa} a ${ventas} ventas anteriores: ${diferencia > 0 ? 'se acreditaron' : 'se descontaron'} ${Math.abs(diferencia).toLocaleString('es-CO')} COP`,
      },
    });
    await tx.auditLog.create({
      data: { userId: contexto.actorId, accion: 'RECALCULAR_COMISION_DATAFONO', tabla: 'cobros_datafono', registroId: titularId, ip: contexto.ip, datos: { tarifa, ventas, diferencia, desde: contexto.desde, hasta: contexto.hasta, saldoDespues } },
    });
    return { titularId, ventas, diferencia, saldoDespues };
  });
}

// Aplica el plan, empresa por empresa. Si una falla (por ejemplo saldo negativo) las demás siguen y se informa cuál falló.
export async function aplicarRecalculo(filas: FilaRecalculo[], contexto: { desde: string; hasta: string; actorId: string; ip?: string }): Promise<ResultadoEmpresa[]> {
  const porEmpresa = new Map<string, FilaRecalculo[]>();
  for (const f of filas) porEmpresa.set(f.titularId, [...(porEmpresa.get(f.titularId) ?? []), f]);
  const resultados: ResultadoEmpresa[] = [];
  for (const [titularId, delaEmpresa] of porEmpresa) {
    try {
      resultados.push(await aplicarEmpresa(titularId, delaEmpresa, contexto));
    } catch (err: any) {
      logger.error('No se pudo aplicar el ajuste de comisión', { titularId, err: err.message });
      resultados.push({ titularId, ventas: 0, diferencia: 0, error: err.message });
    }
  }
  return resultados;
}
