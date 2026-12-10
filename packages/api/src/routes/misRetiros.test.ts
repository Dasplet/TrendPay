import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { encrypt } from '../utils/security';
import { rangoHistorial } from './wallet';

describe('Mis retiros: historial de retiros de la empresa por periodo', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  const retiro = (userId: string, monto: number, createdAt: Date, status = 'procesado') => prisma.withdrawal.create({
    data: {
      userId, bancoNombre: 'Bancolombia', tipoCuenta: 'Ahorros', nombreTitular: 'Cool Company SAS',
      numeroCuenta: encrypt('12345678901'), cedulaTitular: encrypt('900123456'), monto, montoNeto: monto, status, createdAt,
    },
  });

  it('la cuenta principal ve los retiros de la empresa (también los de sus tiendas) filtrados por periodo, con la cuenta enmascarada', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const tienda = await crearSubcuentaDePrueba(e.id, {});
    const otra = await crearUsuarioDePrueba({ saldo: 0 });
    await retiro(e.id, 500000, new Date());
    await retiro(tienda.id, 200000, new Date(), 'pendiente');
    await retiro(e.id, 300000, new Date(rangoHistorial('ayer').gte!.getTime() + 3_600_000));
    await retiro(e.id, 900000, new Date(Date.now() - 60 * 86_400_000));
    await retiro(otra.id, 777000, new Date());

    const pedir = (periodo?: string) => request(app).get('/api/withdrawals/me').query(periodo ? { periodo } : {}).set('Authorization', `Bearer ${tokenPara(e)}`);
    const montos = async (periodo?: string) => (await pedir(periodo)).body.retiros.map((r: any) => r.monto).sort((a: number, b: number) => a - b);

    expect(await montos('hoy')).toEqual([200000, 500000]);
    expect(await montos('ayer')).toEqual([300000]);
    expect(await montos('30d')).toEqual([200000, 300000, 500000]);
    expect(await montos('todo')).toEqual([200000, 300000, 500000, 900000]);
    expect(await montos()).toEqual([200000, 300000, 500000, 900000]); // sin periodo, como antes

    const hoy = (await pedir('hoy')).body.retiros;
    expect(hoy[0].numero_cuenta).toBeUndefined();
    expect(hoy[0].numero_cuenta_masked).not.toContain('12345678901');
  });
});
