import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';

beforeEach(limpiarBaseDeDatos);
afterAll(() => prisma.$disconnect());

// Hora de Colombia
const el = (dia: string, hora = '12:00') => new Date(`${dia}T${hora}:00-05:00`);

describe('GET /api/admin/transactions con filtros combinados', () => {
  async function preparar() {
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const e = await crearUsuarioDePrueba({ saldo: 500_000, nombre: 'Empresa Uno' });
    const demo = await crearUsuarioDePrueba({ nombre: 'Demo' });
    await prisma.user.update({ where: { id: demo.id }, data: { esDemo: true } });
    const mov = (codigo: string, categoria: string, descripcion: string, createdAt: Date, extra: object = {}) => prisma.transaction.create({
      data: { walletId: e.wallet!.id, userId: e.id, codigo, categoria, descripcion, montoBruto: 10_000, montoNeto: 10_000, saldoAntes: 0, saldoDespues: 10_000, createdAt, ...extra },
    });
    await mov('QR-OK', 'consigna', 'Cobro Bre-B por QR vía Kushki', el('2026-12-20'));
    await mov('PSE-OK', 'consigna', 'Consignación PSE vía Kushki', el('2026-12-20'));
    await mov('DTF-OK', 'datafono', 'Cobro con datáfono · Caja 1', el('2026-12-20'));
    await mov('LNK-OK', 'pago_web', 'Pago por Smartlink · Smartlinks', el('2026-12-20'));

    const pago = (reference: string, estado: string, createdAt: Date, userId = e.id, metodo = 'breb') => prisma.kushkiPayment.create({
      data: { userId, metodo, estado, monto: 25_000, reference, createdAt, ...(estado === 'rechazado' ? { motivoRechazo: 'vencido' } : {}) },
    });
    await pago('x-QR18NOCH', 'rechazado', el('2026-12-18', '23:59'));
    await pago('x-QR19INIC', 'rechazado', el('2026-12-19', '00:00'));
    await pago('x-QR21FINA', 'rechazado', el('2026-12-21', '23:59'));
    await pago('x-QR22INIC', 'rechazado', el('2026-12-22', '00:00'));
    await pago('x-QR20PEND', 'pendiente', el('2026-12-20'));
    await pago('x-QR20COMP', 'completado', el('2026-12-20'));
    await pago('x-PSE20REC', 'rechazado', el('2026-12-20'), e.id, 'pse');
    await pago('x-QR20DEMO', 'rechazado', el('2026-12-20'), demo.id);

    const caja = await prisma.terminalKushki.create({ data: { serial: 'P3F6FILTRO01', alias: 'Caja 1', titularId: e.id } });
    const link = await prisma.terminalKushki.create({ data: { serial: 'LINK-1', modelo: 'WEB', alias: 'Smartlinks', titularId: e.id } });
    const cobro = (terminalId: string, ref: string, estado: string) => prisma.cobroDatafono.create({
      data: { terminalId, userId: e.id, clientTransactionId: ref, transactionReference: ref, monto: 30_000, estado, createdAt: el('2026-12-20') },
    });
    await cobro(caja.id, 'DTF20REC', 'rechazado');
    await cobro(caja.id, 'DTF20APR', 'aprobado');
    await cobro(link.id, 'LNK20REC', 'rechazado');

    const pedir = async (query: object) => (await request(app).get('/api/admin/transactions').query(query).set({ Authorization: `Bearer ${tokenPara(admin)}` })).body;
    const codigos = async (query: object) => ((await pedir({ intentos: 1, ...query })).transacciones as any[]).map((t) => t.codigo).sort();
    return { e, mov, pedir, codigos };
  }

  it('cobros QR rechazados entre el 19 y el 21, con los días completos en hora de Colombia', async () => {
    const { pedir, codigos } = await preparar();
    const filtros = { tipo: 'qr', estado: 'rechazada', desde: '2026-12-19', hasta: '2026-12-21' };
    expect(await codigos(filtros)).toEqual(['QR19INIC', 'QR21FINA']);
    const r = await pedir({ intentos: 1, ...filtros });
    expect(r.total).toBe(2);
    expect(r.transacciones[0]).toMatchObject({ status: 'rechazada', monto_bruto: 25_000, monto_neto: 0, comision_valor: 0, sin_movimiento: true, usuario_nombre: 'Empresa Uno' });
    expect(r.transacciones[0].motivo).toMatch(/venció/);
  });

  it('combina varios tipos y estados a la vez, y la búsqueda', async () => {
    const { codigos } = await preparar();
    const dia = { desde: '2026-12-20', hasta: '2026-12-20' };
    expect(await codigos({ ...dia, tipo: 'qr' })).toEqual(['QR-OK', 'QR20PEND']);
    expect(await codigos({ ...dia, tipo: 'qr,datafono', estado: 'exitosa,rechazada' })).toEqual(['DTF-OK', 'DTF20REC', 'QR-OK']);
    expect(await codigos({ ...dia, tipo: 'smartlink' })).toEqual(['LNK-OK', 'LNK20REC']);
    expect(await codigos({ ...dia, tipo: 'consigna' })).toEqual(['PSE-OK', 'PSE20REC']);
    expect(await codigos({ ...dia, estado: 'exitosa' })).toEqual(['DTF-OK', 'LNK-OK', 'PSE-OK', 'QR-OK']);
    expect(await codigos({ ...dia, estado: 'rechazada', q: '30.000' })).toEqual(['DTF20REC', 'LNK20REC']);
    expect(await codigos({ ...dia, estado: 'rechazada', tipo: 'envio' })).toEqual([]);
  });

  it('un retiro rechazado sale como rechazado y no como pendiente', async () => {
    const { e, mov, codigos } = await preparar();
    const w = await prisma.withdrawal.create({ data: { userId: e.id, monto: 10_000, status: 'rechazado', bancoNombre: 'Banco', numeroCuenta: 'x', tipoCuenta: 'ahorros', nombreTitular: 'Empresa Uno', cedulaTitular: 'x', montoNeto: 10_000 } });
    await mov('RET-REC', 'retiro', 'Retiro', el('2026-12-20'), { status: 'pendiente', metadata: { withdrawalId: w.id } });
    await mov('RET-PEN', 'retiro', 'Retiro', el('2026-12-20'), { status: 'pendiente', metadata: { withdrawalId: 'otro' } });
    expect(await codigos({ tipo: 'retiro', estado: 'rechazada' })).toEqual(['RET-REC']);
    expect(await codigos({ tipo: 'retiro', estado: 'pendiente' })).toEqual(['RET-PEN']);
  });

  it('el total cuenta todo aunque la lista venga recortada; sin "intentos" solo salen movimientos', async () => {
    const { pedir } = await preparar();
    const corta = await pedir({ intentos: 1, limit: 2 });
    expect(corta.transacciones).toHaveLength(2);
    expect(corta.total).toBe(12);
    expect((await pedir({})).transacciones).toHaveLength(4); // dashboard y reportes siguen igual
  });

  it('rechaza fechas inválidas o al revés', async () => {
    const { pedir } = await preparar();
    expect((await pedir({ desde: '2026-02-31' })).ok).toBe(false);
    expect((await pedir({ desde: '2026-12-21', hasta: '2026-12-19' })).ok).toBe(false);
  });
});
