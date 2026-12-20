import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';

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
    expect(r.resumen).toEqual({ rechazados: 3, montoRechazado: 67_000, pagadosTrasCancelar: 1, posiblesDobles: 1 });
    expect(r.posiblesDobles[0]).toMatchObject({ monto: 209_900 });
    expect(r.posiblesDobles[0].pagos).toHaveLength(2);
    expect(r.posiblesDobles[0].pagos.some((p: any) => p.pagadoTrasCancelar)).toBe(true);
    expect(r.rechazados.find((p: any) => p.metodo === 'pse').motivo).toMatch(/PSE/);

    const tienda = (await request(app).get('/api/kushki/rechazos').set('Authorization', `Bearer ${tokenPara(pioneros as any)}`)).body;
    expect(tienda.resumen).toEqual({ rechazados: 1, montoRechazado: 7_000, pagadosTrasCancelar: 0, posiblesDobles: 0 });
  });
});
