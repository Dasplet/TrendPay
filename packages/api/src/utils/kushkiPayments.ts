import type { KushkiPayment } from '@prisma/client';
import { prisma } from '../index';
import { genCodigo } from './security';
import { esReferenciaDemo, ticketDemo, ESPERA_PAGO_DEMO_MS } from './esDemo';
import { getTransferStatus, type KushkiTransferStatus } from './kushki';
import { credencialesDePago } from './comerciosKushki';
import { logger } from './logger';
import { calcularComision, comisionDescontada } from './comision';
import { conciliarRetirosEnProceso } from './retiros';

const HORAS_REVISAR_CANCELADOS = 2; // cuánto tiempo se sigue vigilando un QR Bre-B cancelado o vencido

export type EstadoPago = 'completado' | 'pendiente' | 'rechazado';

export interface ResultadoPago {
  estado: EstadoPago;
  saldo?: number;
  acreditado?: number; // lo que de verdad llegó a la billetera (en un cobro Bre-B, el monto menos la comisión)
}

// Consulta el estado real en Kushki y, si el banco aprobó, acredita el saldo.
// Lo usan tanto la confirmación al volver del banco como la conciliación
// periódica, así que debe ser seguro ante llamadas simultáneas: el pago se
// "reclama" con un UPDATE condicional (solo si sigue pendiente) dentro de la
// misma transacción que mueve el saldo, de modo que dos ejecuciones a la vez
// nunca acreditan dos veces.
export async function resolverPagoPse(pago: KushkiPayment): Promise<ResultadoPago> {
  // Un pago Bre-B de un cliente se consulta con las llaves de SU Branch; el resto, con las de TrendPay
  // Un pago de la cuenta demo nunca se le pregunta a Kushki: se da por pagado a los pocos segundos (y uno cancelado sigue cancelado)
  const status: KushkiTransferStatus = esReferenciaDemo(pago.reference)
    ? (pago.estado === 'pendiente' && Date.now() - pago.createdAt.getTime() >= ESPERA_PAGO_DEMO_MS ? { estado: 'aprobada', ticketNumber: ticketDemo() } : { estado: 'pendiente' })
    : await getTransferStatus(pago.reference, await credencialesDePago(pago));

  // Un QR Bre-B cancelado (o vencido) queda "rechazado" aquí, pero el banco todavía puede dejar pagarlo: se vuelve a mirar en Kushki
  // y, si resulta aprobado, se acredita (el dinero ya llegó a Kushki; si no se acreditara se perdería).
  const cancelado = pago.metodo === 'breb' && pago.estado === 'rechazado';
  if (status.estado === 'pendiente') return { estado: cancelado ? 'rechazado' : 'pendiente' };

  if (status.estado === 'rechazada') {
    await prisma.kushkiPayment.updateMany({ where: { id: pago.id, estado: 'pendiente' }, data: { estado: 'rechazado', motivoRechazo: 'rechazado_kushki', rechazadoAt: new Date(), estadoKushkiRechazo: status.estadoKushki ?? null, ...(status.ticketNumber ? { ticketNumber: status.ticketNumber } : {}) } });
    return { estado: 'rechazado' };
  }

  const monto = Number(pago.monto);
  const comisionPct = Number(pago.comisionPct); // la que se cobró al iniciar el pago, aunque la cifra haya cambiado después
  const comisionFija = Number(pago.comisionFija);
  // PSE: la comisión se pagó ENCIMA del monto, así que se acredita completo. Bre-B: la comisión se DESCUENTA de lo cobrado.
  const esBreb = pago.metodo === 'breb';
  const comisionValor = esBreb ? comisionDescontada(monto, comisionPct, comisionFija) : calcularComision(monto, comisionPct, comisionFija);
  const neto = esBreb ? monto - comisionValor : monto;

  const resultado = await prisma.$transaction(async (tx): Promise<ResultadoPago> => {
    const reclamo = await tx.kushkiPayment.updateMany({
      where: { id: pago.id, estado: { in: cancelado ? ['pendiente', 'rechazado'] : ['pendiente'] } },
      data: { estado: 'completado', ticketNumber: status.ticketNumber },
    });
    if (reclamo.count === 0) {
      const actual = await tx.kushkiPayment.findUnique({ where: { id: pago.id } });
      return { estado: (actual?.estado as EstadoPago) ?? 'pendiente' };
    }

    // Si quien consignó es una subcuenta, el dinero va a la billetera de su padre.
    const pagador = await tx.user.findUnique({ where: { id: pago.userId }, select: { cuentaPadreId: true } });
    const wallet = await tx.wallet.findUnique({ where: { userId: pagador?.cuentaPadreId ?? pago.userId } });
    if (!wallet) throw new Error('Billetera no encontrada');

    const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { saldo: { increment: neto } } });
    const saldoDespues = Number.parseFloat(updated.saldo.toString());

    await tx.transaction.create({
      data: {
        walletId: wallet.id,
        userId: pago.userId,
        // La tienda que generó el QR (o inició el pago): así el movimiento queda en esa tienda, como las ventas con datáfono
        sedeId: pagador?.cuentaPadreId ? pago.userId : null,
        codigo: genCodigo('DEP'),
        categoria: 'consigna',
        descripcion: pago.metodo === 'breb' ? (cancelado ? 'Cobro Bre-B por QR vía Kushki (pagado después de cancelar el QR)' : 'Cobro Bre-B por QR vía Kushki') : 'Consignación PSE vía Kushki',
        montoBruto: monto,
        comisionPct,
        comisionValor,
        montoNeto: neto,
        saldoAntes: saldoDespues - neto,
        saldoDespues,
        status: 'exitosa',
        // El ticket de Kushki del pago: con él se encuentra el movimiento en el buscador
        metadata: { ticketNumber: status.ticketNumber ?? null, referencia: pago.reference },
      },
    });

    await tx.notification.create({
      data: {
        userId: pago.userId,
        tipo: 'ok',
        titulo: 'Consignación exitosa',
        mensaje: `Recibiste un pago de ${monto.toLocaleString('es-CO')} COP`,
      },
    });

    return { estado: 'completado', saldo: saldoDespues, acreditado: neto };
  });

  if (resultado.saldo !== undefined) {
    logger.info('Consignación con PSE acreditada', { reference: pago.reference, ticketNumber: status.ticketNumber, userId: pago.userId });
  }
  return resultado;
}

export interface ResumenConciliacion {
  revisados: number;
  completados: number;
  rechazados: number;
  pendientes: number;
  errores: number;
}

// Revisa los PSE que siguen pendientes. Cubre el caso en que el usuario cierra
// el navegador en el banco y nunca vuelve a TrendPay: sin esto su pago quedaría
// pendiente para siempre aunque el banco lo haya aprobado. Kushki recomienda
// reconsultar a los ~10 minutos, por eso por defecto se ignoran los muy
// recientes (el usuario aún puede estar en el banco) y los de más de 24 h.
export async function conciliarPagosPendientes(
  opts: { minEdadMin?: number; maxEdadHoras?: number; limite?: number } = {}
): Promise<ResumenConciliacion> {
  const { minEdadMin = 2, maxEdadHoras = 24, limite = 50 } = opts;
  const ahora = Date.now();

  const pendientes = await prisma.kushkiPayment.findMany({
    where: {
      metodo: { in: ['pse', 'breb'] },
      estado: 'pendiente',
      createdAt: {
        lte: new Date(ahora - minEdadMin * 60_000),
        gte: new Date(ahora - maxEdadHoras * 3_600_000),
      },
    },
    orderBy: { createdAt: 'asc' },
    take: limite,
  });
  // QR Bre-B cancelados o vencidos de las últimas horas: si alguien igual alcanzó a pagarlos, se acreditan
  const canceladosBreb = await prisma.kushkiPayment.findMany({
    where: { metodo: 'breb', estado: 'rechazado', createdAt: { gte: new Date(ahora - HORAS_REVISAR_CANCELADOS * 3_600_000) } },
    orderBy: { createdAt: 'asc' },
    take: limite,
  });
  const pagos = [...pendientes, ...canceladosBreb];

  const resumen: ResumenConciliacion = { revisados: 0, completados: 0, rechazados: 0, pendientes: 0, errores: 0 };

  for (const pago of pagos) {
    resumen.revisados += 1;
    try {
      const { estado } = await resolverPagoPse(pago);
      if (estado === 'completado') resumen.completados += 1;
      else if (estado === 'rechazado') resumen.rechazados += 1;
      else resumen.pendientes += 1;
    } catch (err: any) {
      resumen.errores += 1;
      logger.error('Error conciliando pago PSE', { err: err.message, id: pago.id });
    }
  }

  if (resumen.revisados > 0) logger.info('Conciliación de pagos PSE', { ...resumen });
  return resumen;
}

const INTERVALO_CONCILIACION_MS = 2 * 60_000;

export function iniciarConciliacionKushki(): void {
  // Corre aunque Railway no tenga llaves globales de Kushki: los pagos Bre-B de un cliente se consultan con las llaves de SU Branch
  // (credencialesDePago), y sin esta revisión un QR pagado cuya pantalla se cerró nunca se acreditaría.
  if (process.env.NODE_ENV === 'test') return;

  const timer = setInterval(() => {
    conciliarPagosPendientes().catch((err: any) => logger.error('Falló la conciliación de PSE', { err: err.message }));
    conciliarRetirosEnProceso().catch((err: any) => logger.error('Falló la conciliación de retiros', { err: err.message }));
  }, INTERVALO_CONCILIACION_MS);
  timer.unref();
  logger.info('🔁 Conciliación de pagos PSE/Bre-B y retiros activa (cada 2 minutos)');
}
