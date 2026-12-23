import { createHmac } from 'node:crypto';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';
import { dispersionHabilitada, iniciarDispersion, getPayoutDetalle, KushkiError } from '../utils/kushki';
import { conciliarRetirosEnProceso } from '../utils/retiros';
import { encrypt, decrypt } from '../utils/security';

jest.mock('../utils/kushki', () => ({
  ...jest.requireActual('../utils/kushki'),
  dispersionHabilitada: jest.fn(() => false),
  iniciarDispersion: jest.fn(),
  getPayoutDetalle: jest.fn(),
}));

const mockHabilitada = dispersionHabilitada as jest.Mock;
const mockIniciar = iniciarDispersion as jest.Mock;
const mockDetalle = getPayoutDetalle as jest.Mock;
const detalle = (estado: 'aprobada' | 'rechazada' | 'pendiente') => {
  const estadoKushki = { aprobada: 'APPROVAL', rechazada: 'DECLINED', pendiente: 'PENDING' }[estado];
  return { estado, estadoKushki, responseCode: '', responseText: '', respuesta: { transactionStatus: estadoKushki } };
};

const datosRetiro = {
  bancoNombre: 'Bancolombia',
  tipoCuenta: 'ahorros',
  numeroCuenta: '04512345678',
  cedulaTitular: '1023456789',
  nombreTitular: 'Usuario de Prueba',
  concepto: 'Pago a proveedor',
};

describe('Withdrawals API', () => {
  afterAll(async () => {
    await limpiarBaseDeDatos();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await limpiarBaseDeDatos();
  });

  describe('POST /api/withdrawals', () => {
    it('crea la solicitud, debita el saldo de inmediato y queda pendiente', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });

      const res = await request(app)
        .post('/api/withdrawals')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ ...datosRetiro, monto: 50000 });

      expect(res.status).toBe(201);
      expect(res.body.saldo).toBe(50000);

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(50000);

      const withdrawal = await prisma.withdrawal.findFirst({ where: { userId: user.id } });
      expect(withdrawal?.status).toBe('pendiente');
      expect(withdrawal?.numeroCuenta).not.toBe(datosRetiro.numeroCuenta); // debe quedar cifrado, no en texto plano
    });

    it('exige el concepto, lo guarda sin espacios sobrantes y lo devuelve en el historial', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const auth = `Bearer ${tokenPara(user)}`;
      for (const concepto of [undefined, '', '   ', 'ab', 'x'.repeat(101)]) {
        const res = await request(app).post('/api/withdrawals').set('Authorization', auth).send({ ...datosRetiro, concepto, monto: 20000 });
        expect(res.status).toBe(400);
        expect(res.body.mensaje).toContain('concepto');
      }
      expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(100000);

      const ok = await request(app).post('/api/withdrawals').set('Authorization', auth).send({ ...datosRetiro, concepto: '  Nómina diciembre ', monto: 20000 });
      expect(ok.status).toBe(201);
      const mios = await request(app).get('/api/withdrawals/me').set('Authorization', auth);
      expect(mios.body.retiros[0].concepto).toBe('Nómina diciembre');
    });

    it('con una cuenta inscrita usa los datos guardados y no los que mande la pantalla', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const cuenta = await prisma.bankAccount.create({ data: { userId: user.id, bancoNombre: 'Davivienda', tipoCuenta: 'corriente', numeroCuenta: encrypt('99887766'), cedulaTitular: encrypt('900123456'), nombreTitular: 'Empresa Inscrita' } });
      const res = await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, cuentaId: cuenta.id, monto: 20000 });
      expect(res.status).toBe(201);
      const w = (await prisma.withdrawal.findFirst({ where: { userId: user.id } }))!;
      expect([w.bancoNombre, w.tipoCuenta, w.nombreTitular, decrypt(w.numeroCuenta), decrypt(w.cedulaTitular)]).toEqual(['Davivienda', 'corriente', 'Empresa Inscrita', '99887766', '900123456']);
    });

    it('no permite retirar a la cuenta inscrita de otra persona ni a una eliminada', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const otro = await crearUsuarioDePrueba({ saldo: 0 });
      const ajena = await prisma.bankAccount.create({ data: { userId: otro.id, bancoNombre: 'Davivienda', tipoCuenta: 'ahorros', numeroCuenta: encrypt('99887766'), cedulaTitular: encrypt('900123456'), nombreTitular: 'Otra Persona' } });
      for (const cuentaId of [ajena.id, 'no-existe']) {
        const res = await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, cuentaId, monto: 20000 });
        expect(res.status).toBe(404);
      }
      expect(Number((await prisma.wallet.findUnique({ where: { userId: user.id } }))!.saldo)).toBe(100000);
    });

    it('rechaza montos por debajo del mínimo (fallback $5.000 si no hay Config) y acepta justo el mínimo', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const res = await request(app)
        .post('/api/withdrawals')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ ...datosRetiro, monto: 4999 });
      expect(res.status).toBe(400);
      expect(res.body.mensaje).toContain('5.000');

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(100000); // sin cambios

      const justo = await request(app)
        .post('/api/withdrawals')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ ...datosRetiro, monto: 5000 });
      expect(justo.status).toBe(201);
    });

    it('rechaza si el saldo es insuficiente', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 10000 });
      const res = await request(app)
        .post('/api/withdrawals')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ ...datosRetiro, monto: 50000 });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/withdrawals/me', () => {
    it('devuelve los propios retiros con el número de cuenta enmascarado', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 20000 });

      const res = await request(app).get('/api/withdrawals/me').set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(res.status).toBe(200);
      expect(res.body.retiros).toHaveLength(1);
      expect(res.body.retiros[0].numero_cuenta_masked).toBe('*******5678');
      expect(res.body.retiros[0].numero_cuenta).toBeUndefined();
    });
  });

  describe('Cola de administración', () => {
    it('un usuario normal no puede ver ni aprobar retiros pendientes', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const pend = await request(app).get('/api/withdrawals/pending').set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(pend.status).toBe(403);
    });

    it('el admin aprueba un retiro y este pasa a procesado', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const admin = await crearUsuarioDePrueba({ saldo: 0, rol: 'admin' });

      const crear = await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 30000 });
      const withdrawalId = (await prisma.withdrawal.findFirst({ where: { userId: user.id } }))!.id;
      expect(crear.status).toBe(201);

      const pend = await request(app).get('/api/withdrawals/pending').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(pend.body.retiros).toHaveLength(1);
      expect(pend.body.retiros[0].numero_cuenta).toBe(datosRetiro.numeroCuenta); // admin ve el número completo para poder transferir

      const aprobar = await request(app).put(`/api/withdrawals/${withdrawalId}/approve`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(aprobar.status).toBe(200);

      const withdrawal = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
      expect(withdrawal?.status).toBe('procesado');

      // el saldo del usuario no cambia al aprobar (ya se había debitado al crear la solicitud)
      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(70000);
    });

    it('el admin rechaza un retiro y el saldo se revierte por completo', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const admin = await crearUsuarioDePrueba({ saldo: 0, rol: 'admin' });

      await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 30000 });
      const withdrawalId = (await prisma.withdrawal.findFirst({ where: { userId: user.id } }))!.id;

      const rechazar = await request(app)
        .put(`/api/withdrawals/${withdrawalId}/reject`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ motivo: 'Datos bancarios incorrectos' });
      expect(rechazar.status).toBe(200);

      const withdrawal = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
      expect(withdrawal?.status).toBe('rechazado');
      expect(withdrawal?.notasAdmin).toBe('Datos bancarios incorrectos');

      const wallet = await prisma.wallet.findUnique({ where: { userId: user.id } });
      expect(Number(wallet!.saldo)).toBe(100000); // saldo íntegramente devuelto
    });

    it('GET /api/withdrawals devuelve el historial completo con el número de cuenta enmascarado', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const admin = await crearUsuarioDePrueba({ saldo: 0, rol: 'admin' });
      await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 20000 });

      const res = await request(app).get('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.retiros).toHaveLength(1);
      expect(res.body.retiros[0].numero_cuenta).toBeUndefined();
      expect(res.body.retiros[0].numero_cuenta_masked).toBe('*******5678');
    });

    it('no permite aprobar dos veces el mismo retiro', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const admin = await crearUsuarioDePrueba({ saldo: 0, rol: 'admin' });

      await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 30000 });
      const withdrawalId = (await prisma.withdrawal.findFirst({ where: { userId: user.id } }))!.id;

      await request(app).put(`/api/withdrawals/${withdrawalId}/approve`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      const segundaVez = await request(app).put(`/api/withdrawals/${withdrawalId}/approve`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(segundaVez.status).toBe(400);
    });
  });

  describe('Dispersión con Kushki (KUSHKI_PAYOUTS_ENABLED)', () => {
    async function retiroPendiente(monto = 30000) {
      const user = await crearUsuarioDePrueba({ saldo: 100000 });
      const admin = await crearUsuarioDePrueba({ saldo: 0, rol: 'admin' });
      await request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto });
      const withdrawal = (await prisma.withdrawal.findFirst({ where: { userId: user.id } }))!;
      return { user, admin, withdrawal };
    }
    const aprobar = (id: string, admin: any) => request(app).put(`/api/withdrawals/${id}/approve`).set('Authorization', `Bearer ${tokenPara(admin)}`);
    const saldoDe = async (userId: string) => Number((await prisma.wallet.findUnique({ where: { userId } }))!.saldo);

    beforeEach(() => {
      mockHabilitada.mockReturnValue(true);
      mockIniciar.mockReset().mockResolvedValue({ ticketNumber: 'T-1', transactionReference: 'R-1', respuestas: { init: { status: 'INITIALIZED', ticketNumber: 'T-1' } } });
      mockDetalle.mockReset().mockResolvedValue(detalle('pendiente'));
    });
    afterAll(() => mockHabilitada.mockReturnValue(false));

    it('envía la dispersión con los datos descifrados y deja el retiro en proceso', async () => {
      const { admin, withdrawal } = await retiroPendiente();
      const res = await aprobar(withdrawal.id, admin);

      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('en_proceso');
      expect(mockIniciar).toHaveBeenCalledWith({ bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', numeroCuenta: datosRetiro.numeroCuenta, cedulaTitular: datosRetiro.cedulaTitular, monto: 30000 });

      const w = await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } });
      expect(w?.status).toBe('en_proceso');
      expect(w?.payoutTicket).toBe('T-1');
    });

    it('guarda todas las respuestas de Kushki (envío y estado) en el retiro', async () => {
      mockDetalle.mockResolvedValue(detalle('aprobada'));
      const { admin, withdrawal } = await retiroPendiente();
      await aprobar(withdrawal.id, admin);

      const w = await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } });
      const etapas = (w!.payoutRespuestas as any[]).map((r) => r.etapa);
      expect(etapas).toEqual(['init', 'estado']);
      expect((w!.payoutRespuestas as any[])[1].respuesta).toEqual({ transactionStatus: 'APPROVAL' });
    });

    it('si el banco ya aprobó, queda procesado y no se mueve el saldo', async () => {
      mockDetalle.mockResolvedValue(detalle('aprobada'));
      const { user, admin, withdrawal } = await retiroPendiente();
      const res = await aprobar(withdrawal.id, admin);

      expect(res.body.estado).toBe('procesado');
      expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('procesado');
      expect(await saldoDe(user.id)).toBe(70000);
    });

    it('si el banco rechaza, devuelve el saldo completo', async () => {
      mockDetalle.mockResolvedValue(detalle('rechazada'));
      const { user, admin, withdrawal } = await retiroPendiente();
      const res = await aprobar(withdrawal.id, admin);

      expect(res.body.estado).toBe('rechazado');
      expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('rechazado');
      expect(await saldoDe(user.id)).toBe(100000);
    });

    it('si Kushki rechaza la petición, el retiro vuelve a pendiente y no se toca el saldo', async () => {
      mockIniciar.mockRejectedValue(new KushkiError('Banco no soportado', 422, { respuesta: { etapa: 'bankList' } }));
      const { user, admin, withdrawal } = await retiroPendiente();
      const res = await aprobar(withdrawal.id, admin);

      expect(res.status).toBe(422);
      const w = await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } });
      expect(w?.status).toBe('pendiente');
      expect(w?.aprobadoPor).toBeNull();
      expect(await saldoDe(user.id)).toBe(70000);
    });

    it('si no hay respuesta de Kushki lo deja en proceso sin ticket y el admin lo resuelve a mano', async () => {
      mockIniciar.mockRejectedValue(new KushkiError('timeout', 502));
      const { user, admin, withdrawal } = await retiroPendiente();
      const res = await aprobar(withdrawal.id, admin);

      expect(res.status).toBe(502);
      const w = await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } });
      expect(w?.status).toBe('en_proceso');
      expect(w?.payoutTicket).toBeNull();

      mockIniciar.mockClear();
      const rechazar = await request(app).put(`/api/withdrawals/${withdrawal.id}/reject`).set('Authorization', `Bearer ${tokenPara(admin)}`).send({ motivo: 'No llegó' });
      expect(rechazar.status).toBe(200);
      expect(mockIniciar).not.toHaveBeenCalled();
      expect(await saldoDe(user.id)).toBe(100000);
    });

    it('con manual:true el admin cierra el retiro sin llamar a Kushki', async () => {
      const { user, admin, withdrawal } = await retiroPendiente();
      const res = await request(app).put(`/api/withdrawals/${withdrawal.id}/approve`).set('Authorization', `Bearer ${tokenPara(admin)}`).send({ manual: true });

      expect(res.status).toBe(200);
      expect(mockIniciar).not.toHaveBeenCalled();
      expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('procesado');
      expect(await saldoDe(user.id)).toBe(70000);
    });

    it('el admin consulta el estado en vivo de Kushki por retiro y un usuario normal no puede', async () => {
      const { user, admin, withdrawal } = await retiroPendiente();
      await aprobar(withdrawal.id, admin);
      mockDetalle.mockResolvedValue(detalle('rechazada'));

      const res = await request(app).get(`/api/withdrawals/${withdrawal.id}/kushki`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ticket: 'T-1', estadoKushki: 'DECLINED' });
      expect(getPayoutDetalle).toHaveBeenCalledWith('T-1');

      const comoUsuario = await request(app).get(`/api/withdrawals/${withdrawal.id}/kushki`).set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(comoUsuario.status).toBe(403);
    });

    describe('con el Branch propio del cliente', () => {
      const crearBranch = (userId: string, dispersionActiva: boolean, dispersionCuenta: 'branch' | 'trendpay' = 'branch') =>
        prisma.comercioKushki.create({ data: { userId, publicMerchantId: 'PUBLICAKEY1234567890ab', privateMerchantIdCif: encrypt('PRIVADAKEY1234567890cd'), ambiente: 'produccion', activo: true, dispersionActiva, dispersionCuenta } });
      const pendientes = (admin: any) => request(app).get('/api/withdrawals/pending').set('Authorization', `Bearer ${tokenPara(admin)}`);

      it('con dispersión encendida se envía con las llaves de su Branch, y el estado se consulta con esas mismas', async () => {
        const { user, admin, withdrawal } = await retiroPendiente();
        const branch = await crearBranch(user.id, true);

        expect((await pendientes(admin)).body.retiros[0]).toMatchObject({ ach: true, via_branch: true });
        const res = await aprobar(withdrawal.id, admin);
        expect(res.status).toBe(200);
        expect(mockIniciar).toHaveBeenCalledWith(expect.objectContaining({ monto: 30000 }), expect.objectContaining({ publicId: 'PUBLICAKEY1234567890ab', privateId: 'PRIVADAKEY1234567890cd' }));
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.payoutComercioId).toBe(branch.id);
        expect(mockDetalle).toHaveBeenCalledWith('T-1', expect.objectContaining({ privateId: 'PRIVADAKEY1234567890cd' }));
      });

      it('con Branch pero la dispersión apagada NO usa el saldo de TrendPay: queda para transferir a mano', async () => {
        const { user, admin, withdrawal } = await retiroPendiente();
        await crearBranch(user.id, false);

        expect((await pendientes(admin)).body.retiros[0]).toMatchObject({ ach: false, via_branch: false });
        const res = await aprobar(withdrawal.id, admin);
        expect(res.status).toBe(200);
        expect(mockIniciar).not.toHaveBeenCalled();
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('procesado');
      });

      it('el admin elige cómo salen los retiros del cliente: a mano, cuenta de TrendPay o su Branch; solo admin y solo si el Branch existe', async () => {
        const { user, admin } = await retiroPendiente();
        const poner = (token: any, id: string, modo: string) => request(app).put(`/api/admin/kushki/comercios/${id}/dispersion`).set('Authorization', `Bearer ${token}`).send({ modo });

        expect((await poner(tokenPara(admin), user.id, 'trendpay')).status).toBe(404); // sin Branch
        const branch = await crearBranch(user.id, false);
        expect((await poner(tokenPara(user), user.id, 'branch')).status).toBe(403);
        expect((await poner(tokenPara(admin), user.id, 'inventado')).status).toBe(400);

        expect((await poner(tokenPara(admin), user.id, 'branch')).body).toMatchObject({ ok: true, modo: 'branch' });
        expect(await prisma.comercioKushki.findUnique({ where: { id: branch.id } })).toMatchObject({ dispersionActiva: true, dispersionCuenta: 'branch' });
        expect((await poner(tokenPara(admin), user.id, 'trendpay')).body.modo).toBe('trendpay');
        expect(await prisma.comercioKushki.findUnique({ where: { id: branch.id } })).toMatchObject({ dispersionActiva: true, dispersionCuenta: 'trendpay' });
        expect((await poner(tokenPara(admin), user.id, 'manual')).body.modo).toBe('manual');
        expect((await prisma.comercioKushki.findUnique({ where: { id: branch.id } }))?.dispersionActiva).toBe(false);
        expect(await prisma.auditLog.count({ where: { accion: { in: ['ACTIVAR_DISPERSION_COMERCIO', 'DESACTIVAR_DISPERSION_COMERCIO'] } } })).toBe(3);

        // la cuenta de TrendPay solo se puede elegir si está configurada en el servidor
        mockHabilitada.mockReturnValue(false);
        expect((await poner(tokenPara(admin), user.id, 'trendpay')).status).toBe(400);
      });

      describe('retiro directo (sin aprobación de un admin)', () => {
        const pedir = (user: any, extra: Record<string, unknown> = {}) =>
          request(app).post('/api/withdrawals').set('Authorization', `Bearer ${tokenPara(user)}`).send({ ...datosRetiro, monto: 30000, ...extra });
        const unico = async (userId: string) => (await prisma.withdrawal.findFirst({ where: { userId } }))!;

        it('sale solo por Kushki con las llaves del Branch, con el PIN de quien lo pide, y no pasa por la cola del admin', async () => {
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          const branch = await crearBranch(user.id, true);

          expect((await request(app).get('/api/withdrawals/modo').set('Authorization', `Bearer ${tokenPara(user)}`)).body).toMatchObject({ ok: true, directo: true });
          const res = await pedir(user, { pin: '1234' });

          expect(res.status).toBe(201);
          expect(res.body).toMatchObject({ ok: true, estado: 'en_proceso', saldo: 70000 });
          expect(mockIniciar).toHaveBeenCalledWith(expect.objectContaining({ monto: 30000 }), expect.objectContaining({ privateId: 'PRIVADAKEY1234567890cd' }));
          const w = await unico(user.id);
          expect(w).toMatchObject({ status: 'en_proceso', payoutTicket: 'T-1', payoutComercioId: branch.id, aprobadoPor: user.id });
          const audit = await prisma.auditLog.findFirst({ where: { accion: 'RETIRO_DISPERSION_INICIADA' } });
          expect((audit!.datos as any).directo).toBe(true);
        });

        it('sin PIN o con PIN equivocado no retira nada', async () => {
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true);

          const sinPin = await pedir(user);
          expect(sinPin.status).toBe(400);
          expect(sinPin.body.requierePin).toBe(true);
          expect((await pedir(user, { pin: '9999' })).status).toBe(400); // no 401: la web repetiría la petición y contaría dos fallos
          expect(mockIniciar).not.toHaveBeenCalled();
          expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(0);
          expect(await saldoDe(user.id)).toBe(100000);
        });

        it('si Kushki rechaza el envío, el saldo se devuelve solo y el cliente ve el motivo', async () => {
          mockIniciar.mockRejectedValue(new KushkiError('fondos', 422, { respuesta: { etapa: 'init' } }));
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true);

          const res = await pedir(user, { pin: '1234' });
          expect(res.status).toBe(422);
          expect(res.body.mensaje).toContain('Tu saldo fue devuelto');
          expect(res.body.saldo).toBe(100000);
          expect((await unico(user.id)).status).toBe('rechazado');
          expect(await saldoDe(user.id)).toBe(100000);
        });

        it('si no hay respuesta de Kushki queda en proceso para que TrendPay lo revise y el saldo sigue descontado', async () => {
          mockIniciar.mockRejectedValue(new KushkiError('timeout', 502));
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true);

          const res = await pedir(user, { pin: '1234' });
          expect(res.status).toBe(201);
          expect(res.body.estado).toBe('en_proceso');
          expect(await saldoDe(user.id)).toBe(70000);
          expect(await unico(user.id)).toMatchObject({ status: 'en_proceso', payoutTicket: null });
        });

        it('si el banco rechaza al instante, el saldo vuelve y se avisa', async () => {
          mockDetalle.mockResolvedValue(detalle('rechazada'));
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true);

          const res = await pedir(user, { pin: '1234' });
          expect(res.status).toBe(422);
          expect(await saldoDe(user.id)).toBe(100000);
        });

        it('con la cuenta de payouts de TrendPay sale directo (con PIN) usando las llaves de Railway, no las del Branch', async () => {
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true, 'trendpay');

          expect((await pedir(user)).status).toBe(400); // pide PIN
          const res = await pedir(user, { pin: '1234' });
          expect(res.status).toBe(201);
          expect(res.body).toMatchObject({ ok: true, estado: 'en_proceso', saldo: 70000 });
          expect(mockIniciar).toHaveBeenCalledTimes(1);
          expect(mockIniciar.mock.calls[0]).toHaveLength(1); // sin llaves del Branch: usa las globales
          expect(await unico(user.id)).toMatchObject({ status: 'en_proceso', payoutTicket: 'T-1', payoutComercioId: null, aprobadoPor: user.id });
        });

        it('si la cuenta de payouts de TrendPay no está configurada, el retiro espera al admin (nunca falla en silencio)', async () => {
          mockHabilitada.mockReturnValue(false);
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, true, 'trendpay');

          const res = await pedir(user);
          expect(res.status).toBe(201);
          expect(mockIniciar).not.toHaveBeenCalled();
          expect((await unico(user.id)).status).toBe('pendiente');
        });

        it('con la dispersión apagada el retiro espera al admin y no pide PIN', async () => {
          const user = await crearUsuarioDePrueba({ saldo: 100000 });
          await crearBranch(user.id, false);

          expect((await request(app).get('/api/withdrawals/modo').set('Authorization', `Bearer ${tokenPara(user)}`)).body.directo).toBe(false);
          const res = await pedir(user);
          expect(res.status).toBe(201);
          expect(mockIniciar).not.toHaveBeenCalled();
          expect((await unico(user.id)).status).toBe('pendiente');
        });
      });

      it('no se puede quitar el Branch mientras haya retiros en proceso enviados con sus llaves', async () => {
        const { user, admin, withdrawal } = await retiroPendiente();
        await crearBranch(user.id, true);
        await aprobar(withdrawal.id, admin); // queda en_proceso con ese Branch
        const res = await request(app).delete(`/api/admin/kushki/comercios/${user.id}`).set('Authorization', `Bearer ${tokenPara(admin)}`);
        expect(res.status).toBe(409);
      });
    });

    it('el admin ve el historial de respuestas guardadas y un usuario normal no', async () => {
      mockDetalle.mockResolvedValue(detalle('aprobada'));
      const { user, admin, withdrawal } = await retiroPendiente();
      await aprobar(withdrawal.id, admin);

      const res = await request(app).get(`/api/withdrawals/${withdrawal.id}/respuestas`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.ticket).toBe('T-1');
      expect(res.body.respuestas.map((r: any) => r.etapa)).toEqual(['init', 'estado']);

      const comoUsuario = await request(app).get(`/api/withdrawals/${withdrawal.id}/respuestas`).set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(comoUsuario.status).toBe(403);
    });

    it('un retiro manual (sin ticket) no tiene consulta en Kushki', async () => {
      const { admin, withdrawal } = await retiroPendiente();
      const res = await request(app).get(`/api/withdrawals/${withdrawal.id}/kushki`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(404);
    });

    it('la cola de pendientes informa si el envío ACH está activo', async () => {
      const { admin } = await retiroPendiente();
      const res = await request(app).get('/api/withdrawals/pending').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.body.ach).toBe(true);
    });

    it('un retiro ya enviado a Kushki no se puede aprobar ni rechazar otra vez', async () => {
      const { admin, withdrawal } = await retiroPendiente();
      await aprobar(withdrawal.id, admin);

      expect((await aprobar(withdrawal.id, admin)).status).toBe(400);
      const rechazar = await request(app).put(`/api/withdrawals/${withdrawal.id}/reject`).set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(rechazar.status).toBe(400);
      expect(mockIniciar).toHaveBeenCalledTimes(1);
    });

    it('la conciliación cierra los retiros en proceso cuando el banco responde', async () => {
      const { user, admin, withdrawal } = await retiroPendiente();
      await aprobar(withdrawal.id, admin);

      expect(await conciliarRetirosEnProceso()).toMatchObject({ revisados: 1, enProceso: 1 });

      mockDetalle.mockResolvedValue(detalle('rechazada'));
      expect(await conciliarRetirosEnProceso()).toMatchObject({ revisados: 1, rechazados: 1 });
      expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('rechazado');
      expect(await saldoDe(user.id)).toBe(100000);

      expect(await conciliarRetirosEnProceso()).toMatchObject({ revisados: 0 });
    });

    describe('Webhook de Kushki', () => {
      const SECRETO = 'secreto-de-prueba';
      const hmac = (datos: string) => createHmac('sha256', SECRETO).update(datos).digest('hex');
      const avisoDe = (ticket: string, extra: object = {}) =>
        JSON.stringify({ ticketNumber: ticket, transactionStatus: 'DECLINED', accountNumber: '04512345678', documentNumber: '1023456789', ...extra });

      function enviarAviso(cuerpo: string, opts: { id?: string; firmar?: boolean; simple?: boolean } = {}) {
        const id = opts.id ?? '1792600000';
        const req = request(app).post('/api/kushki/webhooks/payout').set('Content-Type', 'application/json').set('X-Kushki-Id', id);
        if (opts.firmar !== false) {
          if (opts.simple) req.set('X-Kushki-SimpleSignature', hmac(id));
          else req.set('X-Kushki-Signature', hmac(`${cuerpo}.${id}`));
        }
        return req.send(cuerpo);
      }

      beforeEach(() => { process.env.KUSHKI_WEBHOOK_SECRET = SECRETO; });
      afterAll(() => { delete process.env.KUSHKI_WEBHOOK_SECRET; });

      async function retiroEnProceso() {
        const datos = await retiroPendiente();
        await aprobar(datos.withdrawal.id, datos.admin);
        return datos;
      }

      it('rechaza un aviso sin firma o con firma falsa y no toca el retiro', async () => {
        const { withdrawal } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('rechazada'));

        expect((await enviarAviso(avisoDe('T-1'), { firmar: false })).status).toBe(401);
        const falsa = await request(app).post('/api/kushki/webhooks/payout').set('Content-Type', 'application/json')
          .set('X-Kushki-Id', '1792600000').set('X-Kushki-Signature', hmac('otro cuerpo')).send(avisoDe('T-1'));
        expect(falsa.status).toBe(401);
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('en_proceso');
      });

      it('responde 503 si no hay secreto configurado para que Kushki reintente', async () => {
        delete process.env.KUSHKI_WEBHOOK_SECRET;
        expect((await enviarAviso(avisoDe('T-1'))).status).toBe(503);
      });

      it('con firma válida confirma con Kushki, cierra el retiro y devuelve el saldo si fue rechazado', async () => {
        const { user, withdrawal } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('rechazada'));

        const res = await enviarAviso(avisoDe('T-1'));
        expect(res.status).toBe(200);
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('rechazado');
        expect(await saldoDe(user.id)).toBe(100000);
      });

      it('acepta la firma simple y marca procesado cuando el banco aprobó', async () => {
        const { user, withdrawal } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('aprobada'));

        const res = await enviarAviso(avisoDe('T-1', { transactionStatus: 'APPROVAL' }), { simple: true });
        expect(res.status).toBe(200);
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('procesado');
        expect(await saldoDe(user.id)).toBe(70000);
      });

      it('un aviso duplicado es inofensivo: el saldo se devuelve una sola vez', async () => {
        const { user } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('rechazada'));

        expect((await enviarAviso(avisoDe('T-1'))).status).toBe(200);
        expect((await enviarAviso(avisoDe('T-1'))).status).toBe(200);
        expect(await saldoDe(user.id)).toBe(100000);
      });

      it('no decide por lo que dice el aviso: si Kushki aún no confirma, sigue en proceso', async () => {
        const { withdrawal } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('pendiente'));

        expect((await enviarAviso(avisoDe('T-1', { transactionStatus: 'APPROVAL' }))).status).toBe(200);
        expect((await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))?.status).toBe('en_proceso');
      });

      it('guarda el aviso sin número de cuenta ni documento', async () => {
        const { withdrawal } = await retiroEnProceso();
        mockDetalle.mockResolvedValue(detalle('pendiente'));
        await enviarAviso(avisoDe('T-1'));

        const guardado = (await prisma.withdrawal.findUnique({ where: { id: withdrawal.id } }))!.payoutRespuestas as any[];
        const aviso = guardado.find((r) => r.etapa === 'webhook');
        expect(aviso.respuesta.ticketNumber).toBe('T-1');
        expect(JSON.stringify(aviso)).not.toContain('04512345678');
        expect(JSON.stringify(aviso)).not.toContain('1023456789');
      });

      it('responde 404 para un ticket desconocido, así Kushki reintenta más tarde', async () => {
        expect((await enviarAviso(avisoDe('NO-EXISTE'))).status).toBe(404);
      });

      it('responde 500 si no puede consultar a Kushki, así Kushki reintenta', async () => {
        await retiroEnProceso();
        mockDetalle.mockRejectedValue(new KushkiError('caído', 502));
        expect((await enviarAviso(avisoDe('T-1'))).status).toBe(500);
      });

      describe('registro de avisos para el panel', () => {
        const ultimo = () => prisma.kushkiWebhookLog.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });

        it('registra una llamada sin firma y dice por qué se rechazó', async () => {
          await enviarAviso(avisoDe('T-9'), { firmar: false });
          const log = await ultimo();
          expect(log).toMatchObject({ firmaValida: false, estadoHttp: 401, ticket: 'T-9' });
          expect(log.detalle).toContain('Sin firma');
          expect((log.cabeceras as any).conFirma).toBe(false);
        });

        it('registra una firma que no coincide como inválida (secreto o formato distinto)', async () => {
          await request(app).post('/api/kushki/webhooks/payout').set('Content-Type', 'application/json')
            .set('X-Kushki-Id', '55').set('X-Kushki-Signature', hmac('otro')).send(avisoDe('T-9'));
          const log = await ultimo();
          expect(log).toMatchObject({ firmaValida: false, estadoHttp: 401 });
          expect(log.detalle).toContain('Firma inválida');
          expect((log.cabeceras as any)).toMatchObject({ conFirma: true, kushkiId: '55' });
        });

        it('registra los avisos aceptados, los de ticket desconocido y la falta de secreto', async () => {
          await enviarAviso(avisoDe('NO-EXISTE'));
          expect(await ultimo()).toMatchObject({ firmaValida: true, estadoHttp: 404, ticket: 'NO-EXISTE' });

          await retiroEnProceso();
          mockDetalle.mockResolvedValue(detalle('aprobada'));
          await enviarAviso(avisoDe('T-1', { transactionStatus: 'APPROVAL' }));
          expect(await ultimo()).toMatchObject({ firmaValida: true, estadoHttp: 200, ticket: 'T-1', detalle: 'Procesado' });

          delete process.env.KUSHKI_WEBHOOK_SECRET;
          await enviarAviso(avisoDe('T-1'));
          expect((await ultimo()).detalle).toContain('KUSHKI_WEBHOOK_SECRET');
        });

        it('no guarda los datos bancarios ni los valores de las firmas', async () => {
          await enviarAviso(avisoDe('T-9'));
          const texto = JSON.stringify(await ultimo());
          expect(texto).not.toContain('04512345678');
          expect(texto).not.toContain('1023456789');
          expect(texto).not.toContain(hmac('1792600000'));
        });

        it('conserva solo los últimos 300 registros', async () => {
          await prisma.kushkiWebhookLog.createMany({ data: Array.from({ length: 305 }, () => ({ firmaValida: false, estadoHttp: 401 })) });
          await enviarAviso(avisoDe('T-9'), { firmar: false });
          expect(await prisma.kushkiWebhookLog.count()).toBe(300);
        });

        it('la prueba firmada del panel es aceptada y queda registrada como válida', async () => {
          const admin = await crearUsuarioDePrueba({ rol: 'admin' });
          const res = await request(app).post('/api/admin/kushki/webhooks/probar').set('Authorization', `Bearer ${tokenPara(admin)}`);
          expect(res.status).toBe(200);
          expect(res.body.estadoHttp).toBe(200);

          const log = await ultimo();
          expect(log).toMatchObject({ firmaValida: true, estadoHttp: 200, ticket: 'PRUEBA-TRENDPAY' });
          expect(log.detalle).toContain('Prueba interna');
          expect((log.cabeceras as any).userAgent).toBe('TrendPay-prueba-interna');
          expect(await prisma.auditLog.count({ where: { accion: 'PROBAR_WEBHOOK_KUSHKI', userId: admin.id } })).toBe(1);
        });

        it('la prueba firmada avisa si falta el secreto y solo la puede lanzar un administrador', async () => {
          const admin = await crearUsuarioDePrueba({ rol: 'admin' });
          const user = await crearUsuarioDePrueba();
          expect((await request(app).post('/api/admin/kushki/webhooks/probar').set('Authorization', `Bearer ${tokenPara(user)}`)).status).toBe(403);

          delete process.env.KUSHKI_WEBHOOK_SECRET;
          const sinSecreto = await request(app).post('/api/admin/kushki/webhooks/probar').set('Authorization', `Bearer ${tokenPara(admin)}`);
          expect(sinSecreto.status).toBe(400);
          expect(sinSecreto.body.mensaje).toContain('KUSHKI_WEBHOOK_SECRET');
        });

        it('el administrador puede limpiar el registro y queda constancia en la auditoría', async () => {
          await enviarAviso(avisoDe('T-9'), { firmar: false });
          await enviarAviso(avisoDe('T-8'), { firmar: false });
          const admin = await crearUsuarioDePrueba({ rol: 'admin' });
          const user = await crearUsuarioDePrueba();

          expect((await request(app).delete('/api/admin/kushki/webhooks').set('Authorization', `Bearer ${tokenPara(user)}`)).status).toBe(403);
          expect(await prisma.kushkiWebhookLog.count()).toBe(2);

          const res = await request(app).delete('/api/admin/kushki/webhooks').set('Authorization', `Bearer ${tokenPara(admin)}`);
          expect(res.status).toBe(200);
          expect(res.body.eliminados).toBe(2);
          expect(await prisma.kushkiWebhookLog.count()).toBe(0);
          const auditoria = await prisma.auditLog.findFirstOrThrow({ where: { accion: 'LIMPIAR_AVISOS_KUSHKI' } });
          expect((auditoria.datos as any).eliminados).toBe(2);
        });

        it('el panel de administración los lista y un usuario normal no puede verlos', async () => {
          await enviarAviso(avisoDe('T-9'), { firmar: false });
          const admin = await crearUsuarioDePrueba({ rol: 'admin' });
          const user = await crearUsuarioDePrueba();

          const ok = await request(app).get('/api/admin/kushki/webhooks').set('Authorization', `Bearer ${tokenPara(admin)}`);
          expect(ok.status).toBe(200);
          expect(ok.body.secretoConfigurado).toBe(true);
          expect(ok.body.avisos).toHaveLength(1);
          expect(ok.body.avisos[0].ticket).toBe('T-9');

          const no = await request(app).get('/api/admin/kushki/webhooks').set('Authorization', `Bearer ${tokenPara(user)}`);
          expect(no.status).toBe(403);
        });
      });
    });
  });
});
