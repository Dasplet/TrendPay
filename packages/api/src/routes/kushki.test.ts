import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';

jest.mock('../utils/kushki', () => {
  const actual = jest.requireActual('../utils/kushki');
  return { ...actual, chargeCardToken: jest.fn(), initTransfer: jest.fn(), getTransferStatus: jest.fn(), iniciarPagoBreB: jest.fn(), cancelarPagoBreB: jest.fn(), brebHabilitado: jest.fn() };
});
import { chargeCardToken, initTransfer, getTransferStatus, iniciarPagoBreB, cancelarPagoBreB, brebHabilitado, KushkiError } from '../utils/kushki';
import { conciliarPagosPendientes, resolverPagoPse } from '../utils/kushkiPayments';
import { encrypt } from '../utils/security';

describe('Kushki routes', () => {
  afterAll(async () => {
    await limpiarBaseDeDatos();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await limpiarBaseDeDatos();
    jest.clearAllMocks();
  });

  describe('POST /api/kushki/consignar/tarjeta', () => {
    it('acredita el saldo cuando Kushki aprueba el cobro', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      (chargeCardToken as jest.Mock).mockResolvedValue({
        ticketNumber: '024359172387595393',
        transactionReference: 'f70c3f7f-a4d4-4227-bf4f-2fe693cafa0b',
      });

      const res = await request(app)
        .post('/api/kushki/consignar/tarjeta')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_de_prueba_1234567890', monto: 30000 });

      expect(res.status).toBe(200);
      expect(res.body.saldo).toBe(30000);

      // La billetera recibe el monto completo; la comisión (3%, redondeada
      // hacia arriba) se cobra encima, en la tarjeta.
      expect(chargeCardToken).toHaveBeenCalledWith('tok_de_prueba_1234567890', 30900);

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(30000);

      const pago = await prisma.kushkiPayment.findFirst({ where: { userId: user.id } });
      expect(pago!.estado).toBe('completado');
      expect(pago!.metodo).toBe('tarjeta');
      expect(pago!.ticketNumber).toBe('024359172387595393');

      const tx = await prisma.transaction.findFirst({ where: { userId: user.id, categoria: 'consigna' } });
      expect(tx).not.toBeNull();
      expect(Number(tx!.comisionValor)).toBe(900);
      expect(Number(tx!.montoNeto)).toBe(30000);
    });

    it('no acredita saldo y registra el rechazo cuando Kushki lo declina', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      (chargeCardToken as jest.Mock).mockRejectedValue(new KushkiError('Fondos insuficientes', 402));

      const res = await request(app)
        .post('/api/kushki/consignar/tarjeta')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_de_prueba_1234567890', monto: 30000 });

      expect(res.status).toBe(402);
      expect(res.body.mensaje).toBe('Fondos insuficientes');

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);

      const pago = await prisma.kushkiPayment.findFirst({ where: { userId: user.id } });
      expect(pago!.estado).toBe('rechazado');
    });

    it('rechaza un monto por debajo del mínimo', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app)
        .post('/api/kushki/consignar/tarjeta')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_de_prueba_1234567890', monto: 500 });

      expect(res.status).toBe(400);
      expect(chargeCardToken).not.toHaveBeenCalled();
    });

    it('rechaza la solicitud sin token de autenticación', async () => {
      const res = await request(app)
        .post('/api/kushki/consignar/tarjeta')
        .send({ token: 'tok_de_prueba_1234567890', monto: 30000 });
      expect(res.status).toBe(401);
    });
  });

  describe('POST /api/kushki/consignar/pse/iniciar', () => {
    const datosPse = {
      token: 'tok_transferencia_1234567890',
      monto: 30000,
      documentType: 'CC' as const,
      documentNumber: '1023456789',
      email: 'juan.garcia@email.com',
      nombreCompleto: 'Juan García',
    };

    it('abre el pago PSE y devuelve la redirectUrl sin acreditar saldo todavía', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      (initTransfer as jest.Mock).mockResolvedValue({
        redirectUrl: 'https://api-uat.kushkipagos.com/transfer/v1/agent?token=tok_transferencia_1234567890&mid=123',
        transactionReference: '72e06172-cf21-43f2-b8d9-a4d42bda86f1',
      });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/iniciar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send(datosPse);

      expect(res.status).toBe(200);
      expect(res.body.redirectUrl).toContain('kushkipagos.com');

      // El PSE también cobra monto+comisión al banco (30000 + 900).
      expect(initTransfer).toHaveBeenCalledWith(
        datosPse.token,
        30900,
        expect.objectContaining({ fullName: datosPse.nombreCompleto, email: datosPse.email })
      );

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);

      const pago = await prisma.kushkiPayment.findUnique({ where: { reference: datosPse.token } });
      expect(pago!.estado).toBe('pendiente');
      expect(pago!.metodo).toBe('pse');
    });

    it('rechaza un monto por debajo del mínimo', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app)
        .post('/api/kushki/consignar/pse/iniciar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ ...datosPse, monto: 500 });

      expect(res.status).toBe(400);
      expect(initTransfer).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/kushki/consignar/pse/confirmar', () => {
    it('acredita el saldo cuando el banco aprueba la transacción', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_pendiente', metodo: 'pse', monto: 30000, estado: 'pendiente' },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: '9395131991058926' });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/confirmar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_pendiente' });

      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('completado');
      expect(res.body.saldo).toBe(30000);

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(30000);

      const pago = await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_pendiente' } });
      expect(pago!.estado).toBe('completado');

      const tx = await prisma.transaction.findFirst({ where: { userId: user.id, categoria: 'consigna' } });
      expect(Number(tx!.comisionValor)).toBe(900);
      expect(Number(tx!.montoNeto)).toBe(30000);
    });

    it('no acredita saldo mientras el banco sigue validando', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_pendiente', metodo: 'pse', monto: 30000, estado: 'pendiente' },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'pendiente' });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/confirmar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_pendiente' });

      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('pendiente');

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);
    });

    it('marca el pago como rechazado y no acredita saldo cuando el banco lo declina', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_pendiente', metodo: 'pse', monto: 30000, estado: 'pendiente' },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'rechazada' });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/confirmar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_pendiente' });

      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('rechazado');

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);
    });

    it('es idempotente: no vuelve a acreditar un pago ya completado', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 30000 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_completado', metodo: 'pse', monto: 30000, estado: 'completado' },
      });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/confirmar')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_completado' });

      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('completado');
      expect(getTransferStatus).not.toHaveBeenCalled();

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(30000);
    });

    it('rechaza confirmar un pago de otro usuario', async () => {
      const dueno = await crearUsuarioDePrueba();
      const otro = await crearUsuarioDePrueba();
      await prisma.kushkiPayment.create({
        data: { userId: dueno.id, reference: 'tok_ajeno_1234567890', metodo: 'pse', monto: 30000, estado: 'pendiente' },
      });

      const res = await request(app)
        .post('/api/kushki/consignar/pse/confirmar')
        .set('Authorization', `Bearer ${tokenPara(otro)}`)
        .send({ token: 'tok_ajeno_1234567890' });

      expect(res.status).toBe(404);
      expect(getTransferStatus).not.toHaveBeenCalled();
    });
  });

  describe('resolverPagoPse (concurrencia)', () => {
    it('no acredita dos veces si dos resoluciones llegan a la vez', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const pago = await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_carrera_1234567890', metodo: 'pse', monto: 30000, estado: 'pendiente' },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: '555' });

      await Promise.all([resolverPagoPse(pago), resolverPagoPse(pago)]);

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(30000);
      const txs = await prisma.transaction.count({ where: { userId: user.id, categoria: 'consigna' } });
      expect(txs).toBe(1);
    });
  });

  describe('conciliarPagosPendientes', () => {
    const haceMinutos = (m: number) => new Date(Date.now() - m * 60_000);

    it('acredita un PSE aprobado cuyo usuario nunca volvió del banco', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_abandonado_123456', metodo: 'pse', monto: 20000, estado: 'pendiente', createdAt: haceMinutos(15) },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: '777' });

      const resumen = await conciliarPagosPendientes();

      expect(resumen).toEqual({ revisados: 1, completados: 1, rechazados: 0, pendientes: 0, errores: 0 });
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(20000);

      // una segunda pasada ya no encuentra nada pendiente ni vuelve a acreditar
      const segunda = await conciliarPagosPendientes();
      expect(segunda.revisados).toBe(0);
      const despues = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(despues!.saldo)).toBe(20000);
    });

    it('un QR Bre-B cancelado o vencido que el banco igual alcanzó a cobrar se acredita una sola vez', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_cancelado_1', metodo: 'breb', monto: 15000, comisionPct: 0, estado: 'rechazado', createdAt: haceMinutos(20) } });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-TARDE' });

      const resumen = await conciliarPagosPendientes();
      expect(resumen).toMatchObject({ revisados: 1, completados: 1 });
      expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(15000);
      expect((await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_cancelado_1' } }))!.estado).toBe('completado');
      expect((await prisma.transaction.findFirst({ where: { userId: user.id, categoria: 'consigna' } }))!.descripcion).toContain('pagado después de cancelar');

      // ya completado: no se vuelve a mirar ni a acreditar
      expect((await conciliarPagosPendientes()).revisados).toBe(0);
      expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(15000);
    });

    it('un QR Bre-B cancelado que sigue sin pagarse se queda rechazado, y los rechazados de PSE o de hace horas no se revisan', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_cancelado_2', metodo: 'breb', monto: 15000, comisionPct: 0, estado: 'rechazado', createdAt: haceMinutos(20) } });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_pse_rechazado_1', metodo: 'pse', monto: 15000, estado: 'rechazado', createdAt: haceMinutos(20) } });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_viejo_1', metodo: 'breb', monto: 15000, comisionPct: 0, estado: 'rechazado', createdAt: haceMinutos(60 * 5) } });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'pendiente' });

      const resumen = await conciliarPagosPendientes();
      expect(resumen.revisados).toBe(1); // solo el Bre-B reciente
      expect(resumen.completados).toBe(0);
      expect((await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_cancelado_2' } }))!.estado).toBe('rechazado');
      expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(0);
    });

    it('ignora pagos muy recientes y muy antiguos', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_reciente_1234567', metodo: 'pse', monto: 20000, estado: 'pendiente', createdAt: haceMinutos(0.5) },
      });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_antiguo_12345678', metodo: 'pse', monto: 20000, estado: 'pendiente', createdAt: haceMinutos(60 * 30) },
      });

      const resumen = await conciliarPagosPendientes();

      expect(resumen.revisados).toBe(0);
      expect(getTransferStatus).not.toHaveBeenCalled();
    });

    it('un error de Kushki en un pago no detiene el resto', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_falla_123456789', metodo: 'pse', monto: 10000, estado: 'pendiente', createdAt: haceMinutos(20) },
      });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_ok_12345678901', metodo: 'pse', monto: 10000, estado: 'pendiente', createdAt: haceMinutos(10) },
      });
      (getTransferStatus as jest.Mock)
        .mockRejectedValueOnce(new KushkiError('Kushki caído', 502))
        .mockResolvedValueOnce({ estado: 'rechazada' });

      const resumen = await conciliarPagosPendientes();

      expect(resumen).toEqual({ revisados: 2, completados: 0, rechazados: 1, pendientes: 0, errores: 1 });
    });
  });

  describe('GET /api/kushki/consignaciones', () => {
    it('devuelve solo las consignaciones del usuario y el token solo del PSE pendiente', async () => {
      const user = await crearUsuarioDePrueba();
      const otro = await crearUsuarioDePrueba();
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_mio_pendiente_123', metodo: 'pse', monto: 20000, estado: 'pendiente' } });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'DEP-111111', metodo: 'tarjeta', monto: 30000, estado: 'completado' } });
      await prisma.kushkiPayment.create({ data: { userId: otro.id, reference: 'tok_ajeno_pendiente_12', metodo: 'pse', monto: 99000, estado: 'pendiente' } });

      const res = await request(app).get('/api/kushki/consignaciones').set('Authorization', `Bearer ${tokenPara(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.consignaciones).toHaveLength(2);
      const pse = res.body.consignaciones.find((c: any) => c.metodo === 'pse');
      const tarjeta = res.body.consignaciones.find((c: any) => c.metodo === 'tarjeta');
      expect(pse.token).toBe('tok_mio_pendiente_123');
      expect(tarjeta.token).toBeUndefined();
    });

    it('exige autenticación', async () => {
      const res = await request(app).get('/api/kushki/consignaciones');
      expect(res.status).toBe(401);
    });
  });

  describe('Bre-B (pago por QR)', () => {
    const QR = 'data:image/png;base64,iVBORw0KGgo=';

    // Branch de Kushki del cliente: la llave privada se guarda cifrada, como lo hace el panel admin
    const crearBranch = (userId: string, extra: Partial<{ publicMerchantId: string; ambiente: string; activo: boolean }> = {}) =>
      prisma.comercioKushki.create({ data: {
        userId, publicMerchantId: 'PUBLICAKEY1234567890ab', privateMerchantIdCif: encrypt('PRIVADAKEY1234567890cd'),
        ambiente: 'produccion', activo: true, ...extra,
      } });
    const CRED_BRANCH = { publicId: 'PUBLICAKEY1234567890ab', privateId: 'PRIVADAKEY1234567890cd', baseUrl: 'https://api.kushkipagos.com' };

    it('GET /metodos: Bre-B solo se ofrece si la cuenta tiene su Branch y Kushki lo tiene activo ahí', async () => {
      const user = await crearUsuarioDePrueba();
      const auth = { Authorization: `Bearer ${tokenPara(user)}` };
      (brebHabilitado as jest.Mock).mockResolvedValue(true);

      // sin Branch: nunca, aunque el comercio de TrendPay lo tuviera
      expect((await request(app).get('/api/kushki/metodos').set(auth)).body).toMatchObject({ ok: true, breb: false });
      expect(brebHabilitado).not.toHaveBeenCalled();

      await crearBranch(user.id);
      expect((await request(app).get('/api/kushki/metodos').set(auth)).body).toMatchObject({ ok: true, breb: true });
      expect(brebHabilitado).toHaveBeenCalledWith(CRED_BRANCH);

      (brebHabilitado as jest.Mock).mockResolvedValue(false);
      expect((await request(app).get('/api/kushki/metodos').set(auth)).body.breb).toBe(false);
      expect((await request(app).get('/api/kushki/metodos')).status).toBe(401);
    });

    it('GET /metodos dice con qué llave pública y en qué ambiente se cobra (pruebas = sin dinero real)', async () => {
      const user = await crearUsuarioDePrueba();
      const r = await request(app).get('/api/kushki/metodos').set({ Authorization: `Bearer ${tokenPara(user)}` });
      expect(typeof r.body.pruebas).toBe('boolean');
      expect(typeof r.body.publicMerchantId).toBe('string');
      // la llave PRIVADA nunca sale del servidor
      expect(JSON.stringify(r.body)).not.toMatch(/private/i);
    });

    it('un Branch desactivado no ofrece Bre-B', async () => {
      const user = await crearUsuarioDePrueba();
      await crearBranch(user.id, { activo: false });
      (brebHabilitado as jest.Mock).mockResolvedValue(true);
      const res = await request(app).get('/api/kushki/metodos').set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(res.body.breb).toBe(false);
    });

    it('abre el pago con el Branch del cliente, devuelve el QR y no acredita saldo todavía (sin comisión por defecto)', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const branch = await crearBranch(user.id);
      (iniciarPagoBreB as jest.Mock).mockResolvedValue({ token: 'tok_breb_1234567890', qr: QR, ticketNumber: 'T1' });

      const res = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 30000 });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, qr: QR, token: 'tok_breb_1234567890', expiraEnSegundos: 600, comision: 0, neto: 30000 });
      expect(iniciarPagoBreB).toHaveBeenCalledWith(30000, CRED_BRANCH);
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);
      const pago = await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_1234567890' } });
      expect(pago).toMatchObject({ metodo: 'breb', estado: 'pendiente', userId: user.id, comercioId: branch.id });
      expect(Number(pago!.monto)).toBe(30000);
      expect(Number(pago!.comisionPct)).toBe(0);
    });

    it('la comisión del Bre-B (% propio + parte fija) se descuenta de lo cobrado: el QR sale por el monto exacto', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await crearBranch(user.id);
      await prisma.config.upsert({ where: { clave: 'comision_pct' }, create: { clave: 'comision_pct', valor: '7' }, update: { valor: '7' } });
      await prisma.config.upsert({ where: { clave: 'comision_breb_pct' }, create: { clave: 'comision_breb_pct', valor: '3.5' }, update: { valor: '3.5' } });
      await prisma.config.upsert({ where: { clave: 'comision_fija' }, create: { clave: 'comision_fija', valor: '450' }, update: { valor: '450' } });
      (iniciarPagoBreB as jest.Mock).mockResolvedValue({ token: 'tok_breb_comision_1', qr: QR });
      const res = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 100000 });
      expect(res.status).toBe(200);
      expect(iniciarPagoBreB).toHaveBeenCalledWith(100000, CRED_BRANCH); // el cliente paga el precio exacto
      expect(res.body).toMatchObject({ comision: 3950, neto: 96050 });
      const pago = await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_comision_1' } });
      expect(Number(pago!.comisionPct)).toBe(3.5); // la del Bre-B, no la general (7)
      expect(Number(pago!.comisionFija)).toBe(450);

      // Al aprobarse el banco, a la billetera llega el neto y el movimiento muestra la comisión
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-COM' });
      const conf = await request(app).post('/api/kushki/consignar/pse/confirmar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_breb_comision_1' });
      expect(conf.body).toMatchObject({ ok: true, estado: 'completado', saldo: 96050, acreditado: 96050 });
      const tx = await prisma.transaction.findFirst({ where: { userId: user.id, categoria: 'consigna' } });
      expect(Number(tx!.montoBruto)).toBe(100000);
      expect(Number(tx!.comisionValor)).toBe(3950);
      expect(Number(tx!.montoNeto)).toBe(96050);
      await prisma.config.deleteMany({ where: { clave: { in: ['comision_pct', 'comision_breb_pct', 'comision_fija'] } } });
    });

    it('la comisión de un cobro Bre-B nunca pasa del monto cobrado (el neto no queda negativo)', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_chico_001', metodo: 'breb', monto: 300, comisionPct: 3.5, comisionFija: 450, estado: 'pendiente' } });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-CH' });
      const conf = await request(app).post('/api/kushki/consignar/pse/confirmar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_breb_chico_001' });
      expect(conf.body).toMatchObject({ estado: 'completado', saldo: 0, acreditado: 0 });
    });

    it('una subcuenta genera el QR con el Branch de su cuenta padre', async () => {
      const padre = await crearUsuarioDePrueba();
      const hija = await crearSubcuentaDePrueba(padre.id);
      const branch = await crearBranch(padre.id);
      (iniciarPagoBreB as jest.Mock).mockResolvedValue({ token: 'tok_breb_subcuenta_1', qr: QR });
      const res = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(hija)}`).send({ monto: 10000 });
      expect(res.status).toBe(200);
      expect(iniciarPagoBreB).toHaveBeenCalledWith(10000, CRED_BRANCH);
      expect((await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_subcuenta_1' } }))!.comercioId).toBe(branch.id);
    });

    it('sin Branch asignado no genera QR (nunca cae al comercio de TrendPay)', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 30000 });
      expect(res.status).toBe(422);
      expect(res.body.mensaje).toContain('Branch');
      expect(iniciarPagoBreB).not.toHaveBeenCalled();
      expect(await prisma.kushkiPayment.count({ where: { userId: user.id } })).toBe(0);
    });

    it('si el Branch no tiene Bre-B devuelve el motivo y no deja un pago pendiente', async () => {
      const user = await crearUsuarioDePrueba();
      await crearBranch(user.id);
      (iniciarPagoBreB as jest.Mock).mockRejectedValueOnce(new KushkiError('Ha ocurrido un error obteniendo el QR en el init.', 400));
      const falla = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 30000 });
      expect(falla.status).toBe(502);
      expect(falla.body.mensaje).toBe('Kushki no pudo crear el QR. Inténtalo de nuevo o cobra con tarjeta');
      (iniciarPagoBreB as jest.Mock).mockRejectedValue(new KushkiError('Tu comercio no tiene Bre-B (canal QR) habilitado en Kushki', 422));
      const res = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 30000 });
      expect(res.status).toBe(422);
      expect(res.body.mensaje).toContain('Bre-B');
      expect(await prisma.kushkiPayment.count({ where: { userId: user.id } })).toBe(0);
    });

    it('rechaza montos menores al mínimo y exige sesión', async () => {
      const user = await crearUsuarioDePrueba();
      await crearBranch(user.id);
      const corto = await request(app).post('/api/kushki/consignar/breb/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ monto: 500 });
      expect(corto.status).toBe(400);
      expect(iniciarPagoBreB).not.toHaveBeenCalled();
      expect((await request(app).post('/api/kushki/consignar/breb/iniciar').send({ monto: 30000 })).status).toBe(401);
    });

    it('al aprobarse en Kushki se acredita una sola vez, con descripción Bre-B (confirmar y conciliación)', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_aprobado_1', metodo: 'breb', monto: 20000, comisionPct: 0, estado: 'pendiente' } });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-1' });

      const res = await request(app).post('/api/kushki/consignar/pse/confirmar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_breb_aprobado_1' });
      expect(res.body).toMatchObject({ ok: true, estado: 'completado', saldo: 20000 });
      const tx = await prisma.transaction.findFirst({ where: { userId: user.id, categoria: 'consigna' } });
      expect(tx!.descripcion).toBe('Cobro Bre-B por QR vía Kushki');

      const otra = await request(app).post('/api/kushki/consignar/pse/confirmar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_breb_aprobado_1' });
      expect(otra.body.estado).toBe('completado');
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(20000);
    });

    describe('POST /consignar/breb/cancelar', () => {
      const cancelar = (user: any, token: string) => request(app).post('/api/kushki/consignar/breb/cancelar').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token });
      const crearPendiente = (userId: string, reference: string, metodo = 'breb') =>
        prisma.kushkiPayment.create({ data: { userId, reference, metodo, monto: 20000, comisionPct: 0, estado: 'pendiente' } });

      it('cancela el QR en Kushki y cierra el pago sin acreditar nada', async () => {
        const user = await crearUsuarioDePrueba({ saldo: 0 });
        await crearPendiente(user.id, 'tok_breb_cancelar_1');
        (cancelarPagoBreB as jest.Mock).mockResolvedValue(true);
        const res = await cancelar(user, 'tok_breb_cancelar_1');
        expect(res.body).toEqual({ ok: true, estado: 'cancelado' });
        expect(cancelarPagoBreB).toHaveBeenCalledWith('tok_breb_cancelar_1', undefined);
        expect((await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_cancelar_1' } }))!.estado).toBe('rechazado');
        expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(0);
      });

      it('un pago de un Branch se cancela y se consulta con las llaves de ese Branch', async () => {
        const user = await crearUsuarioDePrueba({ saldo: 0 });
        const branch = await crearBranch(user.id);
        await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_branch_001', metodo: 'breb', monto: 20000, comisionPct: 0, estado: 'pendiente', comercioId: branch.id } });
        (cancelarPagoBreB as jest.Mock).mockResolvedValue(false);
        (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-B1' });
        const res = await cancelar(user, 'tok_breb_branch_001');
        expect(cancelarPagoBreB).toHaveBeenCalledWith('tok_breb_branch_001', CRED_BRANCH);
        expect(getTransferStatus).toHaveBeenCalledWith('tok_breb_branch_001', CRED_BRANCH);
        expect(res.body).toMatchObject({ ok: true, estado: 'completado', saldo: 20000 });
      });

      it('si Kushki dice que ya terminó (T023) consulta el estado real y acredita si estaba aprobado', async () => {
        const user = await crearUsuarioDePrueba({ saldo: 0 });
        await crearPendiente(user.id, 'tok_breb_cancelar_2');
        (cancelarPagoBreB as jest.Mock).mockResolvedValue(false);
        (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'BREB-9' });
        const res = await cancelar(user, 'tok_breb_cancelar_2');
        expect(res.body).toMatchObject({ ok: true, estado: 'completado', saldo: 20000 });
      });

      it('no cancela pagos de otro usuario, ni que no sean Bre-B, ni uno ya resuelto', async () => {
        const dueno = await crearUsuarioDePrueba();
        const otro = await crearUsuarioDePrueba();
        await crearPendiente(dueno.id, 'tok_breb_ajeno_123');
        await crearPendiente(otro.id, 'tok_pse_no_breb_12', 'pse');
        await prisma.kushkiPayment.create({ data: { userId: otro.id, reference: 'tok_breb_ya_hecho_1', metodo: 'breb', monto: 1000, comisionPct: 0, estado: 'completado' } });

        expect((await cancelar(otro, 'tok_breb_ajeno_123')).status).toBe(404);
        expect((await cancelar(otro, 'tok_pse_no_breb_12')).status).toBe(404);
        const resuelto = await cancelar(otro, 'tok_breb_ya_hecho_1');
        expect(resuelto.body).toEqual({ ok: true, estado: 'completado' });
        expect(cancelarPagoBreB).not.toHaveBeenCalled();
      });

      it('si Kushki falla al cancelar, el pago sigue pendiente', async () => {
        const user = await crearUsuarioDePrueba();
        await crearPendiente(user.id, 'tok_breb_cancelar_3');
        (cancelarPagoBreB as jest.Mock).mockRejectedValue(new KushkiError('Kushki no respondió', 502));
        expect((await cancelar(user, 'tok_breb_cancelar_3')).status).toBe(502);
        expect((await prisma.kushkiPayment.findUnique({ where: { reference: 'tok_breb_cancelar_3' } }))!.estado).toBe('pendiente');
      });
    });

    it('la conciliación automática también revisa los pagos Bre-B pendientes', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const pago = await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_concilia_1', metodo: 'breb', monto: 10000, comisionPct: 0, estado: 'pendiente' } });
      await prisma.$executeRaw`UPDATE kushki_payments SET created_at = NOW() - INTERVAL '10 minutes' WHERE id = ${pago.id}`;
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'rechazada' });
      const resumen = await conciliarPagosPendientes();
      expect(resumen).toMatchObject({ revisados: 1, rechazados: 1 });
      expect((await prisma.kushkiPayment.findUnique({ where: { id: pago.id } }))!.estado).toBe('rechazado');
    });
  });

  describe('Panel admin de Kushki', () => {
    it('lista pagos con totales por estado', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const user = await crearUsuarioDePrueba();
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'DEP-222222', metodo: 'tarjeta', monto: 30000, estado: 'completado' } });
      await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_admin_pend_12345', metodo: 'pse', monto: 20000, estado: 'pendiente' } });

      const res = await request(app).get('/api/admin/kushki/pagos').set('Authorization', `Bearer ${tokenPara(admin)}`);

      expect(res.status).toBe(200);
      expect(res.body.pagos).toHaveLength(2);
      expect(res.body.totales).toEqual(expect.arrayContaining([
        { estado: 'completado', cantidad: 1, monto: 30000 },
        { estado: 'pendiente', cantidad: 1, monto: 20000 },
      ]));
    });

    it('un usuario normal no puede listar ni conciliar', async () => {
      const user = await crearUsuarioDePrueba();
      const auth = { Authorization: `Bearer ${tokenPara(user)}` };
      expect((await request(app).get('/api/admin/kushki/pagos').set(auth)).status).toBe(403);
      expect((await request(app).post('/api/admin/kushki/conciliar').set(auth)).status).toBe(403);
    });

    it('el admin puede forzar la conciliación', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_forzar_12345678', metodo: 'pse', monto: 15000, estado: 'pendiente' },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: '888' });

      const res = await request(app).post('/api/admin/kushki/conciliar').set('Authorization', `Bearer ${tokenPara(admin)}`);

      expect(res.status).toBe(200);
      expect(res.body.resumen.completados).toBe(1);
    });
  });

  describe('POST /api/admin/kushki/pagos/:id/revisar', () => {
    it('un QR Bre-B que quedó rechazado pero Kushki lo da por pagado se acredita una sola vez', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const pago = await prisma.kushkiPayment.create({
        data: { userId: user.id, reference: 'tok_breb_tardio', metodo: 'breb', monto: 46000, estado: 'rechazado', createdAt: new Date(Date.now() - 30 * 3_600_000) },
      });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'TK-46000', estadoKushki: 'APPROVED' });
      const revisar = () => request(app).post(`/api/admin/kushki/pagos/${pago.id}/revisar`).set('Authorization', `Bearer ${tokenPara(admin)}`);

      const r1 = await revisar();
      expect(r1.status).toBe(200);
      expect(r1.body).toMatchObject({ antes: 'rechazado', ahora: 'completado', estadoKushki: 'APPROVED' });
      const r2 = await revisar();
      expect(r2.body).toMatchObject({ antes: 'completado', ahora: 'completado' });

      expect(await prisma.transaction.count({ where: { userId: user.id, categoria: 'consigna' } })).toBe(1);
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBeGreaterThan(0);
    });

    it('si Kushki no lo da por pagado, sigue rechazado y no mueve saldo; un usuario normal no puede usarla', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const pago = await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_breb_nopago', metodo: 'breb', monto: 46000, estado: 'rechazado' } });
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'pendiente', estadoKushki: 'INITIALIZED' });

      const r = await request(app).post(`/api/admin/kushki/pagos/${pago.id}/revisar`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(r.body).toMatchObject({ antes: 'rechazado', ahora: 'rechazado', estadoKushki: 'INITIALIZED' });
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(0);

      const ajeno = await request(app).post(`/api/admin/kushki/pagos/${pago.id}/revisar`).set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(ajeno.status).toBe(403);
    });
  });
});
