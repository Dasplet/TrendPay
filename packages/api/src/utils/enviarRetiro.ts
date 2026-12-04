import type { Withdrawal } from '@prisma/client';
import { prisma } from '../index';
import { decrypt } from './security';
import { logger } from './logger';
import { iniciarDispersion, mensajeKushki, KushkiError } from './kushki';
import type { DestinoDispersion } from './comerciosKushki';
import { anexarRespuesta, revertirRetiro, resolverRetiroEnProceso, EstadoRetiro } from './retiros';

// Envía un retiro pendiente por Kushki (ACH) con las llaves que indique `destino`. Lo usan el admin al aprobar y el cliente al pedir un
// retiro directo (Branch con la dispersión encendida). Nunca envía dos veces el mismo retiro: se reclama con un UPDATE condicional
// antes de llamar a Kushki.

export type ResultadoEnvio =
  | { tipo: 'ya_procesado' }
  // Kushki rechazó la petición: no salió dinero. Si es directo (automatico) el saldo se devolvió; si lo aprobó un admin, el retiro volvió a pendiente.
  | { tipo: 'rechazado_por_kushki'; explicacion: string; devuelto: boolean }
  // Sin respuesta de Kushki: no se sabe si lo recibió. Queda en proceso, sin reintentar solo; lo resuelve un admin.
  | { tipo: 'sin_confirmar' }
  | { tipo: 'enviado'; estado: EstadoRetiro; ticket: string };

export async function enviarRetiroPorKushki(
  withdrawal: Withdrawal,
  destino: Extract<DestinoDispersion, { tipo: 'branch' | 'global' }>,
  opts: { actorId: string; ip?: string | null; automatico?: boolean }
): Promise<ResultadoEnvio> {
  const reclamo = await prisma.withdrawal.updateMany({
    where: { id: withdrawal.id, status: 'pendiente' },
    data: { status: 'en_proceso', aprobadoPor: opts.actorId, aprobadoAt: new Date() },
  });
  if (reclamo.count === 0) return { tipo: 'ya_procesado' };

  let envio;
  try {
    const datos = {
      bancoNombre: withdrawal.bancoNombre,
      tipoCuenta: withdrawal.tipoCuenta,
      numeroCuenta: decrypt(withdrawal.numeroCuenta),
      cedulaTitular: decrypt(withdrawal.cedulaTitular),
      monto: Number.parseFloat(withdrawal.montoNeto.toString()),
    };
    envio = destino.tipo === 'branch' ? await iniciarDispersion(datos, destino.cred) : await iniciarDispersion(datos);
  } catch (err: any) {
    const definitivo = err instanceof KushkiError && err.status < 500;
    logger.error('Error iniciando dispersión de retiro', { err: err.message, id: withdrawal.id, definitivo, automatico: !!opts.automatico, respuesta: err.respuesta });
    const explicacion = err instanceof KushkiError ? mensajeKushki(err) : err.message;
    // Detalle técnico (etapa, HTTP, código y texto original de Kushki) para que el admin vea la causa real en el motivo del retiro
    const r = err instanceof KushkiError ? (err.respuesta as { etapa?: string; httpStatus?: number | null } | undefined) : undefined;
    const detalle = err instanceof KushkiError ? ` [${r?.etapa ?? 'envío'} · HTTP ${r?.httpStatus ?? err.status} · ${err.codigo ?? 'sin código'}: ${err.message}]`.slice(0, 280) : '';
    if (err instanceof KushkiError && err.respuesta) await anexarRespuesta(withdrawal.id, 'error', err.respuesta);
    if (definitivo) {
      if (opts.automatico) {
        // Retiro directo: nadie lo va a aprobar, así que se devuelve el saldo de una vez
        const devuelto = await prisma.$transaction((tx) => revertirRetiro(tx, withdrawal, { desde: ['en_proceso'], motivo: `Kushki: ${explicacion}${detalle}`, actorId: opts.actorId, ip: opts.ip }));
        return { tipo: 'rechazado_por_kushki', explicacion, devuelto };
      }
      // Kushki rechazó la petición: no salió dinero, el retiro vuelve a la cola.
      await prisma.withdrawal.updateMany({
        where: { id: withdrawal.id, status: 'en_proceso', payoutTicket: null },
        data: { status: 'pendiente', aprobadoPor: null, aprobadoAt: null, notasAdmin: `Kushki: ${explicacion}${detalle}` },
      });
      return { tipo: 'rechazado_por_kushki', explicacion, devuelto: false };
    }
    await prisma.withdrawal.update({ where: { id: withdrawal.id }, data: { notasAdmin: `Envío sin confirmar (${explicacion}). Verifica en el panel de Kushki.` } });
    return { tipo: 'sin_confirmar' };
  }

  const enviado = await prisma.withdrawal.update({
    where: { id: withdrawal.id },
    data: { payoutTicket: envio.ticketNumber, payoutReference: envio.transactionReference, payoutComercioId: destino.tipo === 'branch' ? destino.comercioId : null },
  });
  await anexarRespuesta(withdrawal.id, 'init', envio.respuestas);
  await prisma.auditLog.create({
    data: {
      userId: opts.actorId, accion: 'RETIRO_DISPERSION_INICIADA', tabla: 'withdrawals', registroId: withdrawal.id, ip: opts.ip || null,
      datos: { monto: Number.parseFloat(withdrawal.monto.toString()), banco: withdrawal.bancoNombre, ticket: envio.ticketNumber, directo: !!opts.automatico },
    },
  });

  let estado: EstadoRetiro = 'en_proceso';
  try {
    estado = await resolverRetiroEnProceso(enviado);
  } catch (err: any) {
    logger.warn('No se pudo consultar el estado de la dispersión; la conciliación lo reintentará', { err: err.message, id: withdrawal.id });
  }
  return { tipo: 'enviado', estado, ticket: envio.ticketNumber };
}
