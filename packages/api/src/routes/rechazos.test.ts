import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { procesarAvisoTerminal } from '../utils/ventasTerminal';

let n = 0;
const pago = (userId: string, estado: string, monto: number, minutosAtras: number, metodo = 'breb') => {
  n += 1;
  return prisma.kushkiPayment.create({
    data: {
      userId, reference: `ref-rech-${n}-${Date.now()}`, metodo, estado, monto, comisionPct: 3.5, comisionFija: 0,
      ticketNumber: estado === 'completado' ? `77${Date.now()}${n}` : null, createdAt: new Date(Date.now() - minutosAtras * 60_000),
    },
  });
};

describe('Panel de rechazos de consignaciones', () => {
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  it('muestra rechazados, pagados tras cancelar y posibles cobros dobles; la tienda ve solo lo suyo', async () => {
    const empresa = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Empresa Rechazos' });
    const sanJuan = await crearSubcuentaDePrueba(empresa.id, { permisoRecargar: true });
    const pioneros = await crearSubcuentaDePrueba(empresa.id, { permisoRecargar: true });

    await pago(sanJuan.id, 'rechazado', 50_000, 60);
    await pago(empresa.id, 'rechazado', 10_000, 90, 'pse');
    // Cobro doble en San Juan: el QR se canceló, se pagó igual, y también se pagó el QR nuevo
    const tardio = await pago(sanJuan.id, 'completado', 209_900, 20);
    await pago(sanJuan.id, 'completado', 209_900, 12);
    await prisma.transaction.create({
      data: {
        walletId: (await prisma.wallet.findUnique({ where: { userId: empresa.id } }))!.id, userId: sanJuan.id, sedeId: sanJuan.id, codigo: `DEP-T-${n}`,
        categoria: 'consigna', descripcion: 'Cobro Bre-B por QR vía Kushki (pagado después de cancelar el QR)',
        montoBruto: 209_900, comisionValor: 0, montoNeto: 209_900, saldoAntes: 0, saldoDespues: 0, metadata: { referencia: tardio.reference },
      },
    });
    // No son dobles: mismo valor pero en otra tienda, o en la misma con más de 30 minutos de diferencia
    await pago(pioneros.id, 'completado', 209_900, 15);
    await pago(pioneros.id, 'completado', 5_000, 300);
    await pago(pioneros.id, 'completado', 5_000, 200);
    await pago(pioneros.id, 'rechazado', 7_000, 30);

    const r = (await request(app).get('/api/kushki/rechazos').set('Authorization', `Bearer ${tokenPara(empresa)}`)).body;
    expect(r.resumen).toMatchObject({ rechazados: 3, montoRechazado: 67_000, pagadosTrasCancelar: 1, posiblesDobles: 1 });
    expect(r.posiblesDobles[0]).toMatchObject({ monto: 209_900 });
    expect(r.posiblesDobles[0].pagos).toHaveLength(2);
    expect(r.posiblesDobles[0].pagos.some((p: any) => p.pagadoTrasCancelar)).toBe(true);
    expect(r.rechazados.find((p: any) => p.metodo === 'pse').motivo).toMatch(/PSE/);

    const tienda = (await request(app).get('/api/kushki/rechazos').set('Authorization', `Bearer ${tokenPara(pioneros as any)}`)).body;
    expect(tienda.resumen).toMatchObject({ rechazados: 1, montoRechazado: 7_000, pagadosTrasCancelar: 0, posiblesDobles: 0 });
  });

  it('guarda por qué se rechazó cada QR: cancelado por la tienda o vencido, y cuánto estuvo en pantalla', async () => {
    const empresa = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Empresa Causas' });
    const qr = (minutosAtras: number) => prisma.kushkiPayment.create({
      data: { userId: empresa.id, reference: `DEMO-causa-${++n}-${Date.now()}`, metodo: 'breb', estado: 'pendiente', monto: 12_000, comisionPct: 3.5, comisionFija: 0, createdAt: new Date(Date.now() - minutosAtras * 60_000) },
    });
    const auth = { Authorization: `Bearer ${tokenPara(empresa)}` };
    const cancelado = await qr(1);
    const vencido = await qr(10);
    expect((await request(app).post('/api/kushki/consignar/breb/cancelar').set(auth).send({ token: cancelado.reference })).body.estado).toBe('cancelado');
    expect((await request(app).post('/api/kushki/consignar/breb/cancelar').set(auth).send({ token: vencido.reference, motivo: 'vencido' })).body.estado).toBe('cancelado');
    expect((await request(app).post('/api/kushki/consignar/breb/cancelar').set(auth).send({ token: vencido.reference, motivo: 'otro' })).status).toBe(400);

    const r = (await request(app).get('/api/kushki/rechazos').set(auth)).body;
    expect(r.resumen.porCausa).toEqual({ cancelado_tienda: 1, vencido: 1 });
    const c = r.rechazados.find((p: any) => p.id === cancelado.id);
    expect(c).toMatchObject({ causa: 'cancelado_tienda', motivo: 'La tienda canceló el QR' });
    expect(c.segundosEnPantalla).toBeGreaterThanOrEqual(55);
    expect(c.segundosEnPantalla).toBeLessThan(120);
    expect(r.rechazados.find((p: any) => p.id === vencido.id)).toMatchObject({ causa: 'vencido' });
  });

  it('una venta con tarjeta rechazada en el datáfono queda registrada sin mover el saldo y aparece en Rechazos de su tienda', async () => {
    const empresa = await crearUsuarioDePrueba({ saldo: 1_000, nombre: 'Empresa Tarjetas' });
    const sanJuan = await crearSubcuentaDePrueba(empresa.id, { permisoRecargar: true });
    const terminal = await prisma.terminalKushki.create({ data: { serial: 'P3F6RECHAZO01', alias: 'Caja 1', titularId: empresa.id, sedeId: sanJuan.id } });
    const aviso = { transaction_status: 'DECLINED', transaction_type: 'SALE', transaction_reference: `ref-dec-${Date.now()}`, ticket_number: `11${Date.now()}`, request_amount: 674_550, approved_transaction_amount: 0, created: Date.now() };

    expect((await procesarAvisoTerminal(terminal, aviso)).detalle).toMatch(/rechazada/);
    expect((await procesarAvisoTerminal(terminal, aviso)).detalle).toMatch(/ya estaba registrada/);
    expect(await prisma.cobroDatafono.count()).toBe(1);
    expect(Number((await prisma.wallet.findUnique({ where: { userId: empresa.id } }))!.saldo)).toBe(1_000);
    expect(await prisma.transaction.count({ where: { userId: sanJuan.id } })).toBe(0);

    const r = (await request(app).get('/api/kushki/rechazos').set('Authorization', `Bearer ${tokenPara(sanJuan as any)}`)).body;
    expect(r.resumen).toMatchObject({ rechazados: 1, montoRechazado: 674_550, porCausa: { tarjeta_rechazada: 1 } });
    expect(r.rechazados[0]).toMatchObject({ metodo: 'datafono', motivo: 'Tarjeta rechazada por el banco' });
    expect(r.rechazados[0].tienda).toContain('Caja 1');
  });
});
