import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { rangoHistorial } from './wallet';

let n = 0;
// QR Bre-B pagado (completado) generado por `userId`
const qrPagado = (userId: string, monto: number, createdAt = new Date()) => {
  n += 1;
  return prisma.kushkiPayment.create({
    data: { userId, reference: `ref-qr-${n}-${Date.now()}`, metodo: 'breb', estado: 'completado', monto, comisionPct: 3.5, comisionFija: 0, ticketNumber: `99${Date.now()}${n}`, createdAt },
  });
};

describe('Los cobros con QR Bre-B aparecen en "Mis ventas"', () => {
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  it('la cuenta principal los ve por tienda y en su propio canal; cada tienda ve solo los suyos', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const sanJuan = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    const pioneros = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    await qrPagado(sanJuan.id, 100000);
    await qrPagado(sanJuan.id, 20000);
    await qrPagado(pioneros.id, 50000);
    // Ni los pendientes ni los de otra empresa cuentan
    await prisma.kushkiPayment.create({ data: { userId: sanJuan.id, reference: 'pendiente-1', metodo: 'breb', estado: 'pendiente', monto: 999000 } });
    const otra = await crearUsuarioDePrueba({ saldo: 0 });
    await qrPagado(otra.id, 777000);

    const r = await request(app).get('/api/datafonos/resumen').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(e)}`);
    expect(r.status).toBe(200);
    expect(r.body.porCanal.qr).toMatchObject({ cobros: 3, bruto: 170000 });
    expect(r.body.total.bruto).toBe(170000);
    // 3,5% descontado de cada cobro: 3500 + 700 + 1750
    expect(r.body.porCanal.qr.comision).toBe(5950);
    const sj = r.body.tiendas.find((t: any) => t.sedeId === sanJuan.id);
    expect(sj).toMatchObject({ bruto: 120000, cobros: 2 });
    expect(sj.terminales).toEqual([expect.objectContaining({ alias: 'QR Bre-B', canal: 'qr', bruto: 120000 })]);

    const lista = await request(app).get('/api/datafonos/cobros').set('Authorization', `Bearer ${tokenPara(e)}`);
    expect(lista.body.cobros.filter((c: any) => c.canal === 'qr')).toHaveLength(3);

    const deLaTienda = await request(app).get('/api/datafonos/resumen').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(pioneros)}`);
    expect(deLaTienda.body.porCanal.qr).toMatchObject({ cobros: 1, bruto: 50000 });
  });
});

describe('Historial por periodo', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  it('los periodos usan la hora de Colombia', () => {
    // 9 dic 2026, 02:00 en Colombia (07:00 UTC)
    const ahora = new Date('2026-12-09T07:00:00Z');
    expect(rangoHistorial('hoy', ahora)).toEqual({ gte: new Date('2026-12-09T05:00:00Z') });
    expect(rangoHistorial('ayer', ahora)).toEqual({ gte: new Date('2026-12-08T05:00:00Z'), lt: new Date('2026-12-09T05:00:00Z') });
    expect(rangoHistorial('7d', ahora)).toEqual({ gte: new Date('2026-12-03T05:00:00Z') });
    expect(rangoHistorial('mes', ahora)).toEqual({ gte: new Date('2026-12-01T05:00:00Z') });
    expect(rangoHistorial('mes_anterior', ahora)).toEqual({ gte: new Date('2026-11-01T05:00:00Z'), lt: new Date('2026-12-01T05:00:00Z') });
    expect(rangoHistorial('todo', ahora)).toEqual({});
  });

  it('filtra los movimientos por periodo y marca los cobros QR como cobro con QR', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: e.id } });
    const mov = (codigo: string, descripcion: string, createdAt: Date) => prisma.transaction.create({
      data: { walletId: wallet.id, userId: e.id, codigo, categoria: 'consigna', descripcion, montoBruto: 1000, montoNeto: 965, saldoAntes: 0, saldoDespues: 965, createdAt },
    });
    const DIA = 86_400_000;
    await mov('HOY-1', 'Cobro Bre-B por QR vía Kushki', new Date());
    await mov('AYER-1', 'Consignación PSE vía Kushki', new Date(rangoHistorial('ayer').gte!.getTime() + 3_600_000));
    await mov('VIEJO-1', 'Consignación PSE vía Kushki', new Date(Date.now() - 40 * DIA));

    const pedir = (periodo?: string) => request(app).get('/api/wallet/history').query({ ...(periodo ? { periodo } : {}), limit: 2000 }).set('Authorization', `Bearer ${tokenPara(e)}`);
    const codigos = async (periodo?: string) => (await pedir(periodo)).body.transacciones.map((t: any) => t.codigo).sort();

    expect(await codigos('hoy')).toEqual(['HOY-1']);
    expect(await codigos('ayer')).toEqual(['AYER-1']);
    expect(await codigos('30d')).toEqual(['AYER-1', 'HOY-1']);
    expect(await codigos('todo')).toEqual(['AYER-1', 'HOY-1', 'VIEJO-1']);
    expect(await codigos()).toEqual(['AYER-1', 'HOY-1', 'VIEJO-1']); // sin periodo, como antes

    const hoy = (await pedir('hoy')).body.transacciones[0];
    expect(hoy).toMatchObject({ categoria: 'consigna', tipo: 'cobro_qr_breb' });
  });

  it('el historial dice la tienda de cada movimiento: QR de cada tienda y datáfono "Sin identificar"', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const sanJuan = await prisma.user.update({ where: { id: (await crearSubcuentaDePrueba(e.id, { permisoRecargar: true })).id }, data: { nombre: 'Cool Company San Juan' } });
    const pioneros = await prisma.user.update({ where: { id: (await crearSubcuentaDePrueba(e.id, { permisoRecargar: true })).id }, data: { nombre: 'Cool Company Pioneros' } });
    const mov = (codigo: string, userId: string, sedeId: string | null, descripcion: string, categoria: string, metadata?: object) => prisma.transaction.create({
      data: { walletId: e.wallet!.id, userId, sedeId, codigo, categoria, descripcion, montoBruto: 10000, montoNeto: 10000, saldoAntes: 0, saldoDespues: 10000, ...(metadata ? { metadata } : {}) },
    });
    await mov('DEP-T1', pioneros.id, pioneros.id, 'Cobro Bre-B por QR vía Kushki', 'consigna');
    await mov('DEP-T2', sanJuan.id, sanJuan.id, 'Cobro Bre-B por QR vía Kushki', 'consigna');
    await mov('DTF-T3', sanJuan.id, sanJuan.id, 'Cobro con datáfono · Datáfono sin identificar · Cool Company San Juan', 'datafono', { terminal: 'SIN-IDENTIFICAR-abc' });
    await mov('DEP-T4', e.id, null, 'Consignación PSE vía Kushki', 'consigna');

    const r = await request(app).get('/api/wallet/history').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(e)}`);
    expect(r.status).toBe(200);
    const tienda = (codigo: string) => r.body.transacciones.find((t: any) => t.codigo === codigo).tienda;
    expect(tienda('DEP-T1')).toBe('Cool Company Pioneros');
    expect(tienda('DEP-T2')).toBe('Cool Company San Juan');
    expect(tienda('DTF-T3')).toBe('Sin identificar');
    expect(tienda('DEP-T4')).toBeNull();
  });
});
