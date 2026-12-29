import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../index';
import { authenticate } from '../middleware/auth';
import { walletLimiter, webhookLimiter, consultaPagoLimiter } from '../middleware/rateLimiter';
import { registrarWebhook } from '../utils/kushkiWebhookLog';
import { genCodigo } from '../utils/security';
import { chargeCardToken, initTransfer, iniciarPagoBreB, esFallaPasajeraDeQR, cancelarPagoBreB, getTransferStatus, brebHabilitado, credencialesGlobales, AMBIENTES_KUSHKI, KushkiError } from '../utils/kushki';
import { resolverPagoPse } from '../utils/kushkiPayments';
import { comercioDeTitular, credencialesDePago, secretosDeWebhook } from '../utils/comerciosKushki';
import { anexarRespuesta, resolverRetiroEnProceso } from '../utils/retiros';
import { firmaKushkiValidaConAlguno, sanitizarWebhook, TICKET_PRUEBA_WEBHOOK } from '../utils/kushkiWebhook';
import { logger } from '../utils/logger';
import { comisionGeneralPct, comisionBrebPct, comisionFijaPesos, calcularComision, comisionDescontada } from '../utils/comision';
import { conCuenta, miembrosDe, saldoVisible } from '../utils/cuentas';
import { noEnDemo, esReferenciaDemo, PREFIJO_DEMO } from '../utils/esDemo';
import { randomUUID } from 'node:crypto';
import { rechazosDe, MINUTOS_COBRO_DOBLE } from '../utils/rechazos';
import { PERIODOS_HISTORIAL, rangoHistorial, type PeriodoHistorial } from './wallet';
import { sinBarraFinal } from '../utils/url';

const router = Router();

// ══ POST /api/kushki/webhooks/payout ══
// Aviso de Kushki cuando una dispersión (ACH o Bre-B) queda aprobada o
// rechazada. No lleva sesión: se autentica con la firma HMAC de Kushki. Kushki
// reintenta hasta 7 veces en 3 horas si no recibe 200/201, así que los
// resultados "temporales" (aún no guardamos el ticket, error al consultar) se
// devuelven con error para que reintente, y los duplicados son inofensivos
// porque resolverRetiroEnProceso solo actúa sobre retiros "en_proceso".
// El estado final se confirma consultando la API de Kushki: el aviso solo
// dice de qué retiro se trata, no decide el resultado.
router.post('/webhooks/payout', webhookLimiter, async (req: Request, res: Response) => {
  const secretos = await secretosDeWebhook();
  if (!secretos.length) {
    logger.error('Webhook de Kushki recibido sin KUSHKI_WEBHOOK_SECRET configurado');
    await registrarWebhook(req, { firmaValida: false, estadoHttp: 503, detalle: 'Sin KUSHKI_WEBHOOK_SECRET en el servidor' });
    return res.status(503).json({ ok: false });
  }

  const cuerpoCrudo = (req as Request & { rawBody?: Buffer }).rawBody;
  const firmaOk = !!cuerpoCrudo && firmaKushkiValidaConAlguno(
    cuerpoCrudo,
    {
      id: req.get('x-kushki-id'),
      firma: req.get('x-kushki-signature'),
      firmaSimple: req.get('x-kushki-simplesignature'),
    },
    secretos
  );
  const ticket = typeof req.body?.ticketNumber === 'string' && req.body.ticketNumber ? (req.body.ticketNumber as string) : null;
  if (!firmaOk) {
    logger.warn('Webhook de Kushki con firma inválida', { ip: req.ip });
    const motivo = req.get('x-kushki-signature') || req.get('x-kushki-simplesignature')
      ? 'Firma inválida: el secreto o el formato de la firma no coinciden'
      : 'Sin firma: la llamada no trae X-Kushki-Signature ni X-Kushki-SimpleSignature';
    await registrarWebhook(req, { ticket, firmaValida: false, estadoHttp: 401, detalle: motivo });
    return res.status(401).json({ ok: false });
  }

  if (!ticket) {
    logger.warn('Webhook de Kushki firmado pero sin ticketNumber');
    await registrarWebhook(req, { firmaValida: true, estadoHttp: 200, detalle: 'Firma válida pero sin ticketNumber' });
    return res.status(200).json({ ok: true });
  }

  // Prueba interna lanzada desde el panel de administración: confirma que el secreto y la firma funcionan
  if (ticket === TICKET_PRUEBA_WEBHOOK) {
    await registrarWebhook(req, { ticket, firmaValida: true, estadoHttp: 200, detalle: 'Prueba interna de TrendPay: firma válida' });
    return res.status(200).json({ ok: true });
  }

  try {
    const retiro = await prisma.withdrawal.findFirst({ where: { payoutTicket: ticket } });
    if (!retiro) {
      logger.warn('Webhook de Kushki para un ticket desconocido; Kushki reintentará', { ticket });
      await registrarWebhook(req, { ticket, firmaValida: true, estadoHttp: 404, detalle: 'Ticket desconocido: no hay un retiro con ese ticket' });
      return res.status(404).json({ ok: false });
    }
    await anexarRespuesta(retiro.id, 'webhook', sanitizarWebhook(req.body));
    await resolverRetiroEnProceso(retiro);
    await registrarWebhook(req, { ticket, firmaValida: true, estadoHttp: 200, detalle: 'Procesado' });
    res.status(200).json({ ok: true });
  } catch (err: any) {
    logger.error('Error procesando webhook de Kushki', { err: err.message, ticket });
    await registrarWebhook(req, { ticket, firmaValida: true, estadoHttp: 500, detalle: 'Error interno al procesar el aviso' });
    res.status(500).json({ ok: false });
  }
});

// En el registro del panel se distingue el aviso de una consignación (Bre-B / PSE) del de un retiro.
const registrarConsignacion = (req: Request, d: Parameters<typeof registrarWebhook>[1]) => registrarWebhook(req, { ...d, detalle: `Consignación · ${d.detalle}` });

// ══ POST /api/kushki/webhooks/transfer-in ══
// Aviso de Kushki cuando una consignación por transferencia (Bre-B por QR o PSE) cambia de estado. Misma firma
// HMAC que el de retiros. El aviso solo identifica el pago (por su token o ticket): el resultado se confirma
// siempre consultando la API de Kushki con las llaves con las que se creó el pago, así que un aviso falso o con
// un formato distinto no puede acreditar nada. Si no coincide con ningún pago se responde 200 (p. ej. la prueba
// de validación de Kushki); si falla el procesamiento se responde 500 para que Kushki reintente, y mientras tanto
// la conciliación periódica y la consulta de la pantalla también cierran el pago.
router.post('/webhooks/transfer-in', webhookLimiter, async (req: Request, res: Response) => {
  const secretos = await secretosDeWebhook();
  if (!secretos.length) {
    logger.error('Webhook de Kushki (transfer-in) recibido sin KUSHKI_WEBHOOK_SECRET configurado');
    await registrarConsignacion(req, { firmaValida: false, estadoHttp: 503, detalle: 'Sin KUSHKI_WEBHOOK_SECRET en el servidor' });
    return res.status(503).json({ ok: false });
  }

  const cuerpoCrudo = (req as Request & { rawBody?: Buffer }).rawBody;
  const firmaOk = !!cuerpoCrudo && firmaKushkiValidaConAlguno(
    cuerpoCrudo,
    { id: req.get('x-kushki-id'), firma: req.get('x-kushki-signature'), firmaSimple: req.get('x-kushki-simplesignature') },
    secretos
  );
  const cuerpo: Record<string, any> = req.body && typeof req.body === 'object' ? req.body : {};
  const ticket = typeof cuerpo.ticketNumber === 'string' && cuerpo.ticketNumber ? (cuerpo.ticketNumber as string) : null;
  if (!firmaOk) {
    logger.warn('Webhook de Kushki (transfer-in) con firma inválida', { ip: req.ip });
    const motivo = req.get('x-kushki-signature') || req.get('x-kushki-simplesignature')
      ? 'Firma inválida: el secreto o el formato de la firma no coinciden'
      : 'Sin firma: la llamada no trae X-Kushki-Signature ni X-Kushki-SimpleSignature';
    await registrarConsignacion(req, { ticket, firmaValida: false, estadoHttp: 401, detalle: motivo });
    return res.status(401).json({ ok: false });
  }

  try {
    const candidatos = [cuerpo.token, cuerpo.data?.token, cuerpo.ticketNumber, cuerpo.data?.ticketNumber]
      .filter((v): v is string => typeof v === 'string' && v.length >= 6 && v.length <= 120);
    const pago = candidatos.length
      ? await prisma.kushkiPayment.findFirst({ where: { metodo: { in: ['pse', 'breb'] }, OR: [{ reference: { in: candidatos } }, { ticketNumber: { in: candidatos } }] } })
      : null;
    if (!pago) {
      await registrarConsignacion(req, { ticket, firmaValida: true, estadoHttp: 200, detalle: 'Firma válida pero no coincide con ningún pago de TrendPay' });
      return res.status(200).json({ ok: true });
    }
    // Un QR Bre-B cancelado o vencido (rechazado) se vuelve a mirar: si el banco alcanzó a cobrarlo, se acredita
    if (pago.estado !== 'pendiente' && !(pago.metodo === 'breb' && pago.estado === 'rechazado')) {
      await registrarConsignacion(req, { ticket, firmaValida: true, estadoHttp: 200, detalle: `Pago ya resuelto (${pago.estado})` });
      return res.status(200).json({ ok: true });
    }
    const { estado } = await resolverPagoPse(pago);
    await registrarConsignacion(req, { ticket, firmaValida: true, estadoHttp: 200, detalle: `Procesado: ${estado}` });
    res.status(200).json({ ok: true });
  } catch (err: any) {
    logger.error('Error procesando webhook de Kushki (transfer-in)', { err: err.message, ticket });
    await registrarConsignacion(req, { ticket, firmaValida: true, estadoHttp: 500, detalle: 'Error interno al procesar el aviso' });
    res.status(500).json({ ok: false });
  }
});

// ══ POST /api/kushki/consignar/tarjeta ══
// El frontend tokeniza la tarjeta en el navegador con Kushki.js
// (kushki.requestToken) y solo nos manda el token de un solo uso — nunca
// vemos el número de tarjeta. El cobro es síncrono: aprobado o rechazado
// en la misma respuesta, sin necesidad de webhook para este flujo.
const consignarSchema = z.object({
  token: z.string().min(10),
  monto: z.number().int().positive().min(1000),
});

router.post('/consignar/tarjeta', authenticate, walletLimiter, conCuenta('recargar'), noEnDemo, async (req: Request, res: Response) => {
  const parse = consignarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos de pago inválidos' });

  const { token, monto } = parse.data;
  const reference = genCodigo('DEP');
  // El usuario paga la comisión encima del monto que va a su billetera —
  // igual que "Enviar" — así que Kushki cobra monto+comisión en la tarjeta,
  // pero la billetera solo se acredita con el monto elegido.
  const comisionPct = await comisionGeneralPct();
  const comisionFija = await comisionFijaPesos();
  const comisionValor = calcularComision(monto, comisionPct, comisionFija);
  const totalACobrar = monto + comisionValor;

  try {
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.cuenta!.titularId } });
    if (!wallet) return res.status(404).json({ ok: false, mensaje: 'Billetera no encontrada' });

    const charge = await chargeCardToken(token, totalACobrar);

    const saldo = await prisma.$transaction(async (tx) => {
      const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { saldo: { increment: monto } } });
      const saldoDespues = Number.parseFloat(updated.saldo.toString());

      await tx.transaction.create({
        data: {
          walletId: wallet.id,
          userId: req.user!.id,
          sedeId: req.cuenta!.esSubcuenta ? req.user!.id : null, // la tienda que consignó
          codigo: genCodigo('DEP'),
          categoria: 'consigna',
          descripcion: 'Consignación con tarjeta vía Kushki',
          montoBruto: monto,
          comisionPct,
          comisionValor,
          montoNeto: monto,
          saldoAntes: saldoDespues - monto,
          saldoDespues,
          status: 'exitosa',
        },
      });

      await tx.kushkiPayment.create({
        data: {
          userId: req.user!.id,
          reference,
          metodo: 'tarjeta',
          ticketNumber: charge.ticketNumber,
          monto,
          estado: 'completado',
        },
      });

      await tx.notification.create({
        data: {
          userId: req.user!.id,
          tipo: 'ok',
          titulo: 'Consignación exitosa',
          mensaje: `Se acreditaron ${monto.toLocaleString('es-CO')} COP a tu billetera`,
        },
      });

      return saldoDespues;
    });

    logger.info('Consignación con tarjeta acreditada', { reference, ticketNumber: charge.ticketNumber, userId: req.user!.id });
    res.json({ ok: true, saldo: saldoVisible(req.cuenta, saldo) });
  } catch (err: any) {
    if (err instanceof KushkiError) {
      await prisma.kushkiPayment.create({
        data: { userId: req.user!.id, reference, metodo: 'tarjeta', monto, estado: 'rechazado', motivoRechazo: 'rechazado_kushki', rechazadoAt: new Date() },
      }).catch(() => {});
      return res.status(402).json({ ok: false, mensaje: err.message });
    }
    logger.error('Error procesando consignación con tarjeta', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error procesando el pago' });
  }
});

// ══ POST /api/kushki/consignar/pse/iniciar ══
// El frontend obtiene un token de transferencia con Kushki.js
// (kushki.requestTransferToken) y nos lo manda junto con los datos de
// contacto. A diferencia de la tarjeta, este paso no cobra nada: solo abre
// la transacción en Kushki y nos da una redirectUrl a la que el navegador
// debe ir para que el usuario autorice el débito en su banco (PSE).
const pseIniciarSchema = z.object({
  token: z.string().min(10),
  monto: z.number().int().positive().min(1000),
  documentType: z.enum(['CC', 'NIT', 'CE', 'TI', 'PP']),
  documentNumber: z.string().min(5).max(20),
  email: z.string().email(),
  nombreCompleto: z.string().min(3).max(100),
  telefono: z.string().optional(),
});

router.post('/consignar/pse/iniciar', authenticate, walletLimiter, conCuenta('recargar'), noEnDemo, async (req: Request, res: Response) => {
  const parse = pseIniciarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos de pago inválidos' });

  const { token, monto, nombreCompleto, email, telefono } = parse.data;
  // Mismo modelo que la tarjeta: se debita monto+comisión del banco vía PSE,
  // pero solo `monto` queda registrado como lo que hay que acreditar cuando
  // se confirme el pago (ver /pse/confirmar).
  const comisionPct = await comisionGeneralPct();
  const comisionFija = await comisionFijaPesos();
  const comisionValor = calcularComision(monto, comisionPct, comisionFija);
  const totalACobrar = monto + comisionValor;

  try {
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.cuenta!.titularId } });
    if (!wallet) return res.status(404).json({ ok: false, mensaje: 'Billetera no encontrada' });

    const init = await initTransfer(token, totalACobrar, { fullName: nombreCompleto, email, phoneNumber: telefono });

    await prisma.kushkiPayment.create({
      data: { userId: req.user!.id, reference: token, metodo: 'pse', monto, comisionPct, comisionFija, estado: 'pendiente' },
    });

    logger.info('PSE iniciado', { token, transactionReference: init.transactionReference, userId: req.user!.id });
    res.json({ ok: true, redirectUrl: init.redirectUrl });
  } catch (err: any) {
    if (err instanceof KushkiError) return res.status(402).json({ ok: false, mensaje: err.message });
    logger.error('Error iniciando PSE', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error iniciando el pago' });
  }
});

// ══ POST /api/kushki/consignar/pse/confirmar ══
// Se llama cuando el usuario vuelve del banco (Kushki redirige el navegador
// al callbackUrl con ?token=...). En vez de confiar en ese redirect —
// cualquiera podría llamar a esta ruta con un token ajeno — siempre se
// verifica el estado real consultando a Kushki con la Private-Merchant-Id
// antes de acreditar saldo. Es idempotente: si el pago ya se resolvió,
// devuelve el estado guardado sin volver a tocar la billetera.
const pseConfirmarSchema = z.object({ token: z.string().min(10) });

router.post('/consignar/pse/confirmar', authenticate, consultaPagoLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const parse = pseConfirmarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Token inválido' });

  const { token } = parse.data;

  try {
    const pago = await prisma.kushkiPayment.findUnique({ where: { reference: token } });
    if (!pago || pago.userId !== req.user!.id) return res.status(404).json({ ok: false, mensaje: 'Pago no encontrado' });

    // Un QR Bre-B cancelado o vencido (rechazado) se vuelve a mirar: si el banco alcanzó a cobrarlo, se acredita
    if (pago.estado !== 'pendiente' && !(pago.metodo === 'breb' && pago.estado === 'rechazado')) {
      return res.json({ ok: true, estado: pago.estado });
    }

    const resultado = await resolverPagoPse(pago);
    res.json({ ok: true, ...resultado, saldo: saldoVisible(req.cuenta, resultado.saldo) });
  } catch (err: any) {
    if (err instanceof KushkiError) return res.status(502).json({ ok: false, mensaje: err.message });
    logger.error('Error confirmando PSE', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error confirmando el pago' });
  }
});

// ══ GET /api/kushki/metodos ══
// Qué métodos de consignación se pueden ofrecer hoy. Bre-B solo aparece si la cuenta (padre) tiene su propio
// Branch de Kushki asignado y Kushki tiene Bre-B activo en él.
// También dice con qué llave pública y en qué ambiente cobra TrendPay con tarjeta y PSE: la pantalla de consignar usa
// estos datos (y no su propia configuración) para tokenizar la tarjeta, así el navegador y el servidor nunca quedan en
// ambientes distintos. `pruebas: true` = ambiente de pruebas de Kushki: los pagos NO mueven dinero real.
router.get('/metodos', authenticate, conCuenta(), async (req: Request, res: Response) => {
  const comercio = await comercioDeTitular(req.cuenta!.titularId);
  const global = credencialesGlobales();
  res.json({
    ok: true,
    breb: req.cuenta!.esDemo ? true : comercio ? await brebHabilitado(comercio.cred) : false, // la cuenta demo simula el cobro por QR
    comisionBreb: { pct: await comisionBrebPct(), fija: await comisionFijaPesos() }, // se descuenta de cada cobro por QR
    publicMerchantId: global.publicId,
    pruebas: sinBarraFinal(global.baseUrl) !== sinBarraFinal(AMBIENTES_KUSHKI.produccion),
  });
});

// ══ POST /api/kushki/consignar/breb/iniciar ══
// Pago por QR (Bre-B). El token se pide aquí, en el servidor (Kushki.js todavía no lo soporta), y no cobra nada
// hasta que el cliente escanea el QR con su app bancaria. La comisión (% + parte fija) se descuenta de lo cobrado: el
// cliente paga el monto exacto y se acredita el neto cuando Kushki confirma el pago (/consignar/pse/confirmar o la conciliación automática).
const brebIniciarSchema = z.object({ monto: z.number().int().positive().min(1000) });

router.post('/consignar/breb/iniciar', authenticate, walletLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const parse = brebIniciarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Datos de pago inválidos' });

  const { monto } = parse.data;
  // La comisión se descuenta de lo cobrado: el cliente paga el monto exacto y a la billetera llega el neto
  const comisionPct = await comisionBrebPct();
  const comisionFija = await comisionFijaPesos();
  const totalACobrar = monto;

  try {
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.cuenta!.titularId } });
    if (!wallet) return res.status(404).json({ ok: false, mensaje: 'Billetera no encontrada' });

    // Cuenta demo: no se llama a Kushki. El QR es solo una imagen de ejemplo y el pago ficticio "llega" a los pocos segundos
    // (lo resuelve resolverPagoPse cuando la pantalla pregunta por él)
    if (req.cuenta!.esDemo) {
      const token = `${PREFIJO_DEMO}${randomUUID()}`;
      await prisma.kushkiPayment.create({ data: { userId: req.user!.id, reference: token, metodo: 'breb', monto, comisionPct, comisionFija, estado: 'pendiente' } });
      const comision = comisionDescontada(monto, comisionPct, comisionFija);
      return res.json({ ok: true, demo: true, qr: null, qrTexto: `TrendPay · cuenta demo · cobro de ${monto} COP · dinero ficticio`, token, expiraEnSegundos: 600, comision, neto: monto - comision });
    }

    // El QR se genera con el Branch del cliente (cuenta padre), nunca con el comercio de TrendPay
    const comercio = await comercioDeTitular(req.cuenta!.titularId);
    if (!comercio) {
      return res.status(422).json({ ok: false, mensaje: 'Tu cuenta aún no tiene un Branch de Kushki asignado. Contacta a TrendPay para activarlo' });
    }

    const pago = await iniciarPagoBreB(totalACobrar, comercio.cred);
    await prisma.kushkiPayment.create({
      data: { userId: req.user!.id, reference: pago.token, metodo: 'breb', monto, comisionPct, comisionFija, estado: 'pendiente', comercioId: comercio.comercioId },
    });

    logger.info('Bre-B iniciado', { transactionReference: pago.transactionReference, userId: req.user!.id });
    const comision = comisionDescontada(monto, comisionPct, comisionFija);
    res.json({ ok: true, qr: pago.qr, token: pago.token, expiraEnSegundos: 600, comision, neto: monto - comision });
  } catch (err: any) {
    if (err instanceof KushkiError) {
      logger.warn('No se pudo iniciar Bre-B', { status: err.status, codigo: err.codigo, mensaje: err.message, respuesta: err.respuesta, userId: req.user?.id });
      if (esFallaPasajeraDeQR(err)) return res.status(502).json({ ok: false, mensaje: 'Kushki no pudo crear el QR. Inténtalo de nuevo o cobra con tarjeta' });
      return res.status(err.status === 422 ? 422 : 402).json({ ok: false, mensaje: err.message });
    }
    logger.error('Error iniciando Bre-B', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error iniciando el pago' });
  }
});

// ══ POST /api/kushki/consignar/breb/cancelar ══
// El cliente se arrepiente o se equivocó de monto: se invalida el QR en Kushki y el pago queda cerrado. Si el
// banco ya lo había resuelto (Kushki responde T023) no se cancela: se consulta el estado real, que puede
// acreditar el saldo si en ese instante ya estaba aprobado.
// motivo: 'vencido' cuando lo anula la app porque se acabó el contador; si no, lo canceló la tienda
const brebCancelarSchema = z.object({ token: z.string().min(10), motivo: z.enum(['cancelado_tienda', 'vencido']).optional() });

router.post('/consignar/breb/cancelar', authenticate, walletLimiter, conCuenta('recargar'), async (req: Request, res: Response) => {
  const parse = brebCancelarSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ ok: false, mensaje: 'Token inválido' });

  try {
    const pago = await prisma.kushkiPayment.findUnique({ where: { reference: parse.data.token } });
    if (pago?.userId !== req.user!.id || pago.metodo !== 'breb') return res.status(404).json({ ok: false, mensaje: 'Pago no encontrado' });
    if (pago.estado !== 'pendiente') return res.json({ ok: true, estado: pago.estado });
    if (esReferenciaDemo(pago.reference)) {
      await prisma.kushkiPayment.updateMany({ where: { id: pago.id, estado: 'pendiente' }, data: { estado: 'rechazado', motivoRechazo: parse.data.motivo ?? 'cancelado_tienda', rechazadoAt: new Date() } });
      return res.json({ ok: true, estado: 'cancelado' });
    }

    const cancelado = await cancelarPagoBreB(pago.reference, await credencialesDePago(pago));
    if (!cancelado) {
      const resultado = await resolverPagoPse(pago);
      return res.json({ ok: true, ...resultado, saldo: resultado.saldo === undefined ? undefined : saldoVisible(req.cuenta, resultado.saldo) });
    }

    await prisma.kushkiPayment.updateMany({ where: { id: pago.id, estado: 'pendiente' }, data: { estado: 'rechazado', motivoRechazo: parse.data.motivo ?? 'cancelado_tienda', rechazadoAt: new Date() } });
    // Se deja constancia de qué dice Kushki justo después de cancelar (sirve para saber si el QR quedó realmente anulado)
    let estadoKushkiDespues = 'sin consulta';
    let ticketKushki: string | undefined;
    try {
      const st = await getTransferStatus(pago.reference, await credencialesDePago(pago));
      estadoKushkiDespues = st?.estadoKushki ?? 'sin consulta';
      ticketKushki = st?.ticketNumber; // si Kushki le dio ticket, se guarda: es el número que se puede rastrear con Kushki
    } catch { /* solo es para el registro */ }
    await prisma.kushkiPayment.update({ where: { id: pago.id }, data: { estadoKushkiRechazo: estadoKushkiDespues, ...(ticketKushki ? { ticketNumber: ticketKushki } : {}) } }).catch(() => undefined);
    logger.info('Bre-B cancelado por el cliente', { userId: req.user!.id, estadoKushkiDespues });
    res.json({ ok: true, estado: 'cancelado' });
  } catch (err: any) {
    if (err instanceof KushkiError) return res.status(502).json({ ok: false, mensaje: err.message });
    logger.error('Error cancelando Bre-B', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error cancelando el pago' });
  }
});

// ══ GET /api/kushki/rechazos?periodo=30d ══
// Consignaciones rechazadas, pagadas después de cancelar el QR y posibles cobros dobles. La cuenta principal ve las de toda la
// empresa (con sus tiendas); una tienda, solo las suyas.
router.get('/rechazos', authenticate, conCuenta(), async (req: Request, res: Response) => {
  try {
    const periodo = (PERIODOS_HISTORIAL as readonly string[]).includes(String(req.query.periodo)) ? (req.query.periodo as PeriodoHistorial) : '30d';
    const ids = req.cuenta!.esSubcuenta ? [req.user!.id] : await miembrosDe(req.cuenta!.titularId);
    res.json({ ok: true, periodo, minutosCobroDoble: MINUTOS_COBRO_DOBLE, ...(await rechazosDe(ids, rangoHistorial(periodo))) });
  } catch (err: any) {
    logger.error('Error consultando rechazos', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error consultando los rechazos' });
  }
});

// ══ GET /api/kushki/consignaciones ══
// Historial de consignaciones de la billetera (incluye las de las subcuentas
// que la comparten). Para un PSE pendiente se devuelve el token solo a quien
// lo inició, para que pueda pedir "Verificar ahora" sin depender de haber
// vuelto del banco.
router.get('/consignaciones', authenticate, conCuenta(), async (req: Request, res: Response) => {
  try {
    const miembros = await miembrosDe(req.cuenta!.titularId);
    const pagos = await prisma.kushkiPayment.findMany({
      where: { userId: { in: miembros } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    res.json({
      ok: true,
      consignaciones: pagos.map((p) => ({
        id: p.id,
        metodo: p.metodo,
        estado: p.estado,
        monto: Number(p.monto),
        createdAt: p.createdAt,
        token: (p.metodo === 'pse' || p.metodo === 'breb') && p.estado === 'pendiente' && p.userId === req.user!.id ? p.reference : undefined,
      })),
    });
  } catch (err: any) {
    logger.error('Error consultando consignaciones', { err: err.message, userId: req.user?.id });
    res.status(500).json({ ok: false, mensaje: 'Error consultando tus consignaciones' });
  }
});

export default router;
