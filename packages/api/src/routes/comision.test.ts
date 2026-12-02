import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';
import { calcularComision, comisionDescontada, comisionDatafono } from '../utils/comision';

jest.mock('../utils/kushki', () => {
  const actual = jest.requireActual('../utils/kushki');
  return { ...actual, chargeCardToken: jest.fn(), initTransfer: jest.fn(), getTransferStatus: jest.fn() };
});
import { chargeCardToken, initTransfer, getTransferStatus } from '../utils/kushki';
import { resolverPagoPse } from '../utils/kushkiPayments';

describe('Comisión general configurable', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { in: ['comision_pct', 'comision_breb_pct', 'comision_fija'] } } }); await prisma.$disconnect(); });
  beforeEach(async () => {
    await limpiarBaseDeDatos();
    await prisma.config.deleteMany({ where: { clave: { in: ['comision_pct', 'comision_breb_pct', 'comision_fija'] } } });
    jest.clearAllMocks();
  });

  const admin = async () => tokenPara(await crearUsuarioDePrueba({ rol: 'admin' }));
  const fijar = (token: string, comisionPct: number) => request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({ comisionPct });
  const leer = (token: string) => request(app).get('/api/admin/comision').set('Authorization', `Bearer ${token}`);

  it('el cálculo redondea hacia arriba en pesos enteros, sin sumar un peso de más por decimales de máquina', () => {
    expect(calcularComision(30000, 3)).toBe(900);
    expect(calcularComision(10001, 3)).toBe(301);   // 300.03 → 301
    expect(calcularComision(1000, 0)).toBe(0);
    expect(calcularComision(100, 3.1)).toBe(4);     // 3.1 → 4
    expect(calcularComision(1000, 2.5)).toBe(25);   // exacto: no sube a 26
    expect(calcularComision(40000, 2.5)).toBe(1000);
  });

  it('sin nada guardado la comisión es 3%', async () => {
    expect((await leer(await admin())).body.comisionPct).toBe(3);
  });

  it('el administrador la cambia, queda guardada y al volver a leerla es la misma (no vuelve al 3%)', async () => {
    const token = await admin();
    expect((await fijar(token, 2.5)).status).toBe(200);
    expect((await leer(token)).body.comisionPct).toBe(2.5);
    expect((await leer(await admin())).body.comisionPct).toBe(2.5); // otra sesión distinta
    expect((await prisma.config.findUniqueOrThrow({ where: { clave: 'comision_pct' } })).valor).toBe('2.5');

    // las métricas del dashboard muestran la cifra vigente
    const metricas = await request(app).get('/api/admin/metrics').set('Authorization', `Bearer ${token}`);
    expect(metricas.body.metricas.comision_pct).toBe(2.5);
    expect(metricas.body.metricas.comision_datafono_pct).toBe(0); // la de datáfonos es otra cifra, con su propia configuración
  });

  it('acepta de 0% a 20%, rechaza lo demás y solo la cambia un administrador; queda auditada con el valor anterior', async () => {
    const token = await admin();
    expect((await fijar(token, 0)).status).toBe(200);
    expect((await fijar(token, 20)).status).toBe(200);
    expect((await fijar(token, 20.5)).status).toBe(400);
    expect((await fijar(token, -1)).status).toBe(400);
    expect((await leer(token)).body.comisionPct).toBe(20);

    const cliente = await crearUsuarioDePrueba({ saldo: 0 });
    expect((await fijar(tokenPara(cliente), 1)).status).toBe(403);
    expect((await leer(tokenPara(cliente))).status).toBe(403);

    const auditoria = await prisma.auditLog.findMany({ where: { accion: 'COMISION_MODIFICADA' }, orderBy: { createdAt: 'asc' } });
    expect(auditoria).toHaveLength(2);
    expect(auditoria[1].datos).toEqual({ antes: { comision: 0, breb: 0, fija: 0 }, despues: { comision: 20, breb: 0, fija: 0 } });
  });

  it('un cliente ve la comisión vigente para mostrar el total real antes de pagar', async () => {
    const cliente = await crearUsuarioDePrueba({ saldo: 0 });
    const token = tokenPara(cliente);
    expect((await request(app).get('/api/wallet/comision').set('Authorization', `Bearer ${token}`)).body.comisionPct).toBe(3);
    await fijar(await admin(), 1.5);
    expect((await request(app).get('/api/wallet/comision').set('Authorization', `Bearer ${token}`)).body.comisionPct).toBe(1.5);
  });

  it('la comisión suma el porcentaje y una parte fija en pesos; en los cobros descontados nunca pasa del monto', () => {
    expect(calcularComision(100000, 3.5, 450)).toBe(3950);
    expect(calcularComision(1000, 0, 450)).toBe(450);
    expect(calcularComision(10001, 3.5, 450)).toBe(801);   // 350.035 → 351 + 450
    expect(comisionDescontada(100000, 3.5, 450)).toBe(3950);
    expect(comisionDescontada(300, 3.5, 450)).toBe(300);   // tope: el neto queda en 0, no negativo
    expect(comisionDatafono(100000, 3.5, 450)).toBe(3950);
    expect(comisionDatafono(12345, 3.5, 450)).toBe(432 + 450); // el datáfono redondea al peso más cercano: 432,075 → 432
    expect(comisionDatafono(200, 3.5, 450)).toBe(200);
  });

  it('el administrador fija la parte fija y la del Bre-B; queda guardada, auditada y la ven los clientes', async () => {
    const token = await admin();
    expect((await request(app).get('/api/admin/comision').set('Authorization', `Bearer ${token}`)).body).toMatchObject({ comisionPct: 3, comisionBrebPct: 0, comisionFija: 0 });
    const res = await request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({ comisionPct: 3.5, comisionBrebPct: 3.5, comisionFija: 450 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ comisionPct: 3.5, comisionBrebPct: 3.5, comisionFija: 450 });
    expect((await request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({ comisionFija: -1 })).status).toBe(400);
    expect((await request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({})).status).toBe(400);
    const cliente = tokenPara(await crearUsuarioDePrueba({ saldo: 0 }));
    expect((await request(app).get('/api/wallet/comision').set('Authorization', `Bearer ${cliente}`)).body).toMatchObject({ comisionPct: 3.5, comisionFija: 450 });
    const metricas = await request(app).get('/api/admin/metrics').set('Authorization', `Bearer ${token}`);
    expect(metricas.body.metricas.comision_fija).toBe(450);
  });

  it('PSE y tarjeta: la comisión (% + fija) se cobra ENCIMA y la billetera recibe el monto completo', async () => {
    const token = await admin();
    await request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({ comisionPct: 3.5, comisionFija: 450 });
    const user = await crearUsuarioDePrueba({ saldo: 0 });
    (chargeCardToken as jest.Mock).mockResolvedValue({ ticketNumber: 'tk-fija', transactionReference: 'ref-fija' });
    const res = await request(app).post('/api/kushki/consignar/tarjeta').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_tarjeta_fija_1234', monto: 100000 });
    expect(res.status).toBe(200);
    expect(chargeCardToken).toHaveBeenCalledWith('tok_tarjeta_fija_1234', 103950); // 100.000 + 3,5% + 450
    const tx = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id } });
    expect(Number(tx.comisionValor)).toBe(3950);
    expect(Number(tx.montoNeto)).toBe(100000);

    (initTransfer as jest.Mock).mockResolvedValue({ redirectUrl: 'https://banco.test/pagar', transactionReference: 'tr-fija' });
    const pse = await request(app).post('/api/kushki/consignar/pse/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`)
      .send({ token: 'tok_pse_fija_1234567', monto: 100000, documentType: 'CC', documentNumber: '1023456789', email: 'a@b.co', nombreCompleto: 'Marta Gómez' });
    expect(pse.status).toBe(200);
    expect(initTransfer).toHaveBeenCalledWith('tok_pse_fija_1234567', 103950, expect.anything());
    const pago = await prisma.kushkiPayment.findFirstOrThrow({ where: { reference: 'tok_pse_fija_1234567' } });
    expect(Number(pago.comisionFija)).toBe(450);
    await request(app).put('/api/admin/comision').set('Authorization', `Bearer ${token}`).send({ comisionFija: 0 }); // cambia antes de acreditar
    (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'tk-pse-fija' });
    await resolverPagoPse(pago);
    const txPse = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id, categoria: 'consigna', montoBruto: 100000 }, orderBy: { createdAt: 'desc' } });
    expect(Number(txPse.comisionValor)).toBe(3950); // la original (con la fija de 450)
    expect(Number(txPse.montoNeto)).toBe(100000);
  });

  describe('recalcular la comisión de ventas de datáfono ya hechas', () => {
    const URL_RECALCULO = '/api/datafonos/admin/recalcular-comision';

    async function escenario() {
      const empresa = await crearUsuarioDePrueba({ saldo: 5000, nombre: 'Cool Company' });
      const otra = await crearUsuarioDePrueba({ saldo: 100000, nombre: 'Otra Empresa' });
      const terminal = await prisma.terminalKushki.create({ data: { serial: 'SERIAL-RECALC-1', alias: 'Caja 1', titularId: empresa.id } });
      const terminalOtra = await prisma.terminalKushki.create({ data: { serial: 'SERIAL-RECALC-2', alias: 'Caja 2', titularId: otra.id } });
      const venta = async (t: { id: string }, titular: { id: string }, ref: string, monto: number, fecha: string, extra: object = {}) => {
        const cobro = await prisma.cobroDatafono.create({
          data: { terminalId: t.id, userId: titular.id, clientTransactionId: ref, monto, comisionPct: 4, estado: 'aprobado', origen: 'terminal', tipo: 'cobro', createdAt: new Date(fecha), ...extra },
        });
        const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: titular.id } });
        const comision = Math.round(monto * 0.04);
        await prisma.transaction.create({
          data: { walletId: wallet.id, userId: titular.id, codigo: `DTF-${ref}`, categoria: 'datafono', descripcion: 'Cobro con datáfono', montoBruto: monto, comisionPct: 4, comisionValor: comision, montoNeto: monto - comision, saldoAntes: 0, saldoDespues: monto - comision, status: 'exitosa', createdAt: new Date(fecha), metadata: { cobroId: cobro.id } },
        });
        return cobro;
      };
      await venta(terminal, empresa, 'previa-1', 100000, '2026-11-20T15:00:00Z'); // 4% = 4.000 → 3.950 (baja 50)
      await venta(terminal, empresa, 'previa-2', 10000, '2026-11-21T15:00:00Z');  // 4% = 400   → 800   (sube 400)
      await venta(terminal, empresa, 'previa-3', 100000, '2026-10-01T15:00:00Z'); // fuera del rango
      await venta(terminalOtra, otra, 'previa-4', 200000, '2026-11-22T15:00:00Z'); // 8.000 → 7.450 (baja 550)
      await venta(terminal, empresa, 'previa-5', 50000, '2026-11-23T15:00:00Z', { estado: 'reembolsado', origen: 'trendpay' }); // no se toca
      return { empresa, otra };
    }
    const saldoDe = async (id: string) => Number((await prisma.wallet.findUniqueOrThrow({ where: { userId: id } })).saldo);

    it('vista previa: solo lee, no cambia saldos ni movimientos', async () => {
      const token = await admin();
      const { empresa } = await escenario();
      const base = `${URL_RECALCULO}?desde=2026-11-01&hasta=2026-11-30`;

      const res = await request(app).get(`${base}&titularId=${empresa.id}&pct=3.5&fija=450`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        soloVistaPrevia: true, ventas: 2, bruto: 110000, comisionActual: 4400, comisionNueva: 4750, diferencia: -350,
        ventasQueBajan: 1, ventasQueSuben: 1, ventasIguales: 0, tarifasActuales: [{ tarifa: '4% + $0', ventas: 2 }],
      });
      // Sin empresa cuenta todas
      const todas = await request(app).get(`${base}&pct=3.5&fija=450`).set('Authorization', `Bearer ${token}`);
      expect(todas.body).toMatchObject({ ventas: 3, comisionActual: 12400, comisionNueva: 12200, diferencia: 200 });
      expect(todas.body.porEmpresa).toHaveLength(2);
      // Sin pct ni fija usa la tarifa vigente (por defecto 0% + $0 en pruebas)
      expect((await request(app).get(`${base}&titularId=${empresa.id}`).set('Authorization', `Bearer ${token}`)).body).toMatchObject({ tarifaNueva: { pct: 0, fija: 0 }, comisionNueva: 0, diferencia: 4400 });

      expect(await saldoDe(empresa.id)).toBe(5000);
      expect(await prisma.cobroDatafono.count({ where: { comisionPct: 4 } })).toBe(5);
      expect(await prisma.transaction.count({ where: { categoria: 'ajuste' } })).toBe(0);
      expect((await request(app).get(`${URL_RECALCULO}?desde=hoy&hasta=2026-11-30`).set('Authorization', `Bearer ${token}`)).status).toBe(400);
      expect((await request(app).get(`${URL_RECALCULO}?desde=2026-12-01&hasta=2026-11-01`).set('Authorization', `Bearer ${token}`)).status).toBe(400);
      expect((await request(app).get(base).set('Authorization', `Bearer ${tokenPara(empresa)}`)).status).toBe(403);
    });

    it('aplicar: cada venta pasa a la tarifa nueva UNA sola vez, la billetera se ajusta con un movimiento y el historial muestra la comisión nueva', async () => {
      const token = await admin();
      const { empresa, otra } = await escenario();
      const cuerpo = { desde: '2026-11-01', hasta: '2026-11-30', pct: 3.5, fija: 450, confirmar: true };

      const res = await request(app).post(URL_RECALCULO).set('Authorization', `Bearer ${token}`).send(cuerpo);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, ventasActualizadas: 3, diferenciaTotal: 200, conError: 0 });
      expect(await saldoDe(empresa.id)).toBe(5000 - 350);   // paga 350 más en total
      expect(await saldoDe(otra.id)).toBe(100000 + 550);    // recibe 550 más

      const cobro = await prisma.cobroDatafono.findFirstOrThrow({ where: { clientTransactionId: 'previa-1' } });
      expect([Number(cobro.comisionPct), Number(cobro.comisionFija)]).toEqual([3.5, 450]);
      const tx = await prisma.transaction.findFirstOrThrow({ where: { codigo: 'DTF-previa-1' } });
      expect([Number(tx.comisionPct), Number(tx.comisionValor), Number(tx.montoNeto)]).toEqual([3.5, 3950, 96050]);
      // fuera del rango y reembolsada desde TrendPay: intactas
      expect(Number((await prisma.cobroDatafono.findFirstOrThrow({ where: { clientTransactionId: 'previa-3' } })).comisionPct)).toBe(4);
      expect(Number((await prisma.cobroDatafono.findFirstOrThrow({ where: { clientTransactionId: 'previa-5' } })).comisionPct)).toBe(4);

      const ajuste = await prisma.transaction.findFirstOrThrow({ where: { userId: empresa.id, categoria: 'ajuste' } });
      expect(Number(ajuste.montoNeto)).toBe(-350);
      expect(Number(ajuste.saldoDespues)).toBe(4650);
      expect(await prisma.auditLog.count({ where: { accion: 'RECALCULAR_COMISION_DATAFONO' } })).toBe(2);

      // Aplicar de nuevo no vuelve a mover nada
      const otraVez = await request(app).post(URL_RECALCULO).set('Authorization', `Bearer ${token}`).send(cuerpo);
      expect(otraVez.body).toMatchObject({ ventasActualizadas: 0, diferenciaTotal: 0 });
      expect(await saldoDe(empresa.id)).toBe(4650);
      expect(await prisma.transaction.count({ where: { categoria: 'ajuste' } })).toBe(2);
    });

    it('aplicar exige confirmar y tarifa explícita; no deja una billetera en negativo y sigue con las demás', async () => {
      const token = await admin();
      const { empresa, otra } = await escenario();
      const post = (cuerpo: object) => request(app).post(URL_RECALCULO).set('Authorization', `Bearer ${token}`).send(cuerpo);
      expect((await post({ desde: '2026-11-01', hasta: '2026-11-30', pct: 3.5, fija: 450 })).status).toBe(400);               // sin confirmar
      expect((await post({ desde: '2026-11-01', hasta: '2026-11-30', confirmar: true })).status).toBe(400);                    // sin tarifa
      expect((await request(app).post(URL_RECALCULO).set('Authorization', `Bearer ${tokenPara(empresa)}`).send({ desde: '2026-11-01', hasta: '2026-11-30', pct: 3.5, fija: 450, confirmar: true })).status).toBe(403);

      await prisma.wallet.update({ where: { userId: empresa.id }, data: { saldo: 100 } }); // no alcanza para pagar los 350 de más
      const res = await post({ desde: '2026-11-01', hasta: '2026-11-30', pct: 3.5, fija: 450, confirmar: true });
      expect(res.body).toMatchObject({ conError: 1, ventasActualizadas: 1 });
      expect(await saldoDe(empresa.id)).toBe(100);                       // no se tocó
      expect(Number((await prisma.cobroDatafono.findFirstOrThrow({ where: { clientTransactionId: 'previa-1' } })).comisionPct)).toBe(4);
      expect(await saldoDe(otra.id)).toBe(100550);                        // la otra empresa sí se ajustó
    });
  });

  describe('se aplica en las operaciones', () => {
    it('enviar dinero: el emisor paga monto + la comisión vigente, y se registra con esa cifra', async () => {
      await fijar(await admin(), 2.5);
      const emisor = await crearUsuarioDePrueba({ saldo: 100000 });
      const receptor = await crearUsuarioDePrueba({ saldo: 0 });
      const res = await request(app).post('/api/wallet/enviar').set('Authorization', `Bearer ${tokenPara(emisor)}`).send({ destino: receptor.cedula, monto: 40000 });
      expect(res.status).toBe(200);

      const saldo = async (id: string) => Number((await prisma.wallet.findUnique({ where: { userId: id } }))!.saldo);
      expect(await saldo(emisor.id)).toBe(100000 - 40000 - 1000); // 2,5% de 40.000 = 1.000
      expect(await saldo(receptor.id)).toBe(40000);
      const tx = await prisma.transaction.findFirstOrThrow({ where: { userId: emisor.id, categoria: 'envio' } });
      expect(Number(tx.comisionPct)).toBe(2.5);
      expect(Number(tx.comisionValor)).toBe(1000);
    });

    it('con comisión 0% el envío no cobra nada extra', async () => {
      await fijar(await admin(), 0);
      const emisor = await crearUsuarioDePrueba({ saldo: 50000 });
      const receptor = await crearUsuarioDePrueba({ saldo: 0 });
      await request(app).post('/api/wallet/enviar').set('Authorization', `Bearer ${tokenPara(emisor)}`).send({ destino: receptor.cedula, monto: 20000 });
      expect(Number((await prisma.wallet.findUnique({ where: { userId: emisor.id } }))!.saldo)).toBe(30000);
    });

    it('consignar con tarjeta: Kushki cobra monto + la comisión vigente y la billetera recibe el monto', async () => {
      await fijar(await admin(), 5);
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      (chargeCardToken as jest.Mock).mockResolvedValue({ ticketNumber: 'tk-1', transactionReference: 'ref-1' });
      const res = await request(app).post('/api/kushki/consignar/tarjeta').set('Authorization', `Bearer ${tokenPara(user)}`).send({ token: 'tok_de_prueba_1234567890', monto: 20000 });
      expect(res.status).toBe(200);
      expect(chargeCardToken).toHaveBeenCalledWith('tok_de_prueba_1234567890', 21000); // 20.000 + 5%
      const tx = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id } });
      expect(Number(tx.comisionPct)).toBe(5);
      expect(Number(tx.montoNeto)).toBe(20000);
    });

    it('PSE: el pago guarda la comisión con la que se cobró; si el administrador la cambia antes de acreditar, se registra la original', async () => {
      const token = await admin();
      await fijar(token, 5);
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      (initTransfer as jest.Mock).mockResolvedValue({ redirectUrl: 'https://banco.test/pagar', transactionReference: 'tr-1' });
      const res = await request(app).post('/api/kushki/consignar/pse/iniciar').set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ token: 'tok_pse_comision_1234', monto: 20000, documentType: 'CC', documentNumber: '1023456789', email: 'a@b.co', nombreCompleto: 'Marta Gómez' });
      expect(res.status).toBe(200);
      expect(initTransfer).toHaveBeenCalledWith('tok_pse_comision_1234', 21000, expect.anything()); // 20.000 + 5%
      const pago = await prisma.kushkiPayment.findFirstOrThrow({ where: { reference: 'tok_pse_comision_1234' } });
      expect(Number(pago.comisionPct)).toBe(5);

      // el administrador baja la comisión mientras el cliente paga en el banco
      await fijar(token, 1);
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'tk-pse-1' });
      await resolverPagoPse(pago);

      const tx = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id, categoria: 'consigna' } });
      expect(Number(tx.comisionPct)).toBe(5);   // la que se le cobró, no la nueva
      expect(Number(tx.comisionValor)).toBe(1000);
      expect(Number(tx.montoNeto)).toBe(20000);
    });

    it('los pagos que ya existían antes de este cambio se registran con el 3% con el que se cobraron', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 0 });
      const pago = await prisma.kushkiPayment.create({ data: { userId: user.id, reference: 'tok_viejo_1234567890', metodo: 'pse', monto: 10000 } });
      expect(Number(pago.comisionPct)).toBe(3);
      (getTransferStatus as jest.Mock).mockResolvedValue({ estado: 'aprobada', ticketNumber: 'tk-viejo' });
      await resolverPagoPse(pago);
      const tx = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id } });
      expect(Number(tx.comisionValor)).toBe(300);
    });
  });
});
