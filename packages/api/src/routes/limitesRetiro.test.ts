import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';

type Usuario = Parameters<typeof tokenPara>[0];
const datos = { bancoNombre: 'Bancolombia', tipoCuenta: 'Ahorros', numeroCuenta: '12345678901', cedulaTitular: '1020304050', nombreTitular: 'Empresa SAS', concepto: 'Prueba' };

describe('Límite diario de retiro por empresa', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  const auth = (u: Usuario) => `Bearer ${tokenPara(u)}`;
  const retirar = (u: Usuario, monto: number) => request(app).post('/api/withdrawals').set('Authorization', auth(u)).send({ ...datos, monto });
  const modo = async (u: Usuario) => (await request(app).get('/api/withdrawals/modo').set('Authorization', auth(u))).body;
  const guardar = (u: Usuario, cuerpo: object) => request(app).put('/api/admin/limites-retiro').set('Authorization', auth(u)).send(cuerpo);

  it('sin configurar nada el tope es de 3.000.000 y se puede cambiar solo para una empresa', async () => {
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const a = await crearUsuarioDePrueba({ saldo: 20_000_000 });
    const b = await crearUsuarioDePrueba({ saldo: 20_000_000 });
    expect((await retirar(a, 3_000_001)).status).toBe(400);

    expect((await guardar(admin, { titularId: a.id, limite: 10_000_000 })).status).toBe(200);
    expect((await retirar(a, 8_000_000)).status).toBe(201);
    expect(await modo(a)).toMatchObject({ limiteDiario: 10_000_000, disponibleHoy: 2_000_000 });
    expect((await retirar(a, 2_000_001)).status).toBe(400);
    expect((await retirar(b, 3_000_001)).status).toBe(400);

    const lista = await request(app).get('/api/admin/limites-retiro').set('Authorization', auth(admin));
    expect(lista.body.general).toBe(3_000_000);
    expect(lista.body.empresas.find((e: any) => e.id === a.id)).toMatchObject({ limite: 10_000_000, retiradoHoy: 8_000_000 });
    expect(lista.body.empresas.find((e: any) => e.id === b.id)).toMatchObject({ limite: null, retiradoHoy: 0 });

    // null: vuelve al general
    expect((await guardar(admin, { titularId: a.id, limite: null })).status).toBe(200);
    expect(await modo(a)).toMatchObject({ limiteDiario: 3_000_000, disponibleHoy: 0 });
  });

  it('el general aplica a las que no tienen uno propio, y las tiendas suman con su empresa', async () => {
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const padre = await crearUsuarioDePrueba({ saldo: 20_000_000 });
    const tienda = await crearSubcuentaDePrueba(padre.id, { permisoRetirar: true });
    const sinPermiso = await crearSubcuentaDePrueba(padre.id, { permisoRetirar: false });
    expect((await guardar(admin, { limite: 5_000_000 })).status).toBe(200);

    expect((await retirar(tienda, 4_000_000)).status).toBe(201);
    expect((await retirar(padre, 1_000_001)).status).toBe(400);
    expect((await retirar(padre, 1_000_000)).status).toBe(201);
    expect((await modo(sinPermiso)).limiteDiario).toBeUndefined();
  });

  it('solo un administrador lo cambia, sobre una cuenta principal y con un valor válido', async () => {
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const e = await crearUsuarioDePrueba({ saldo: 0 });
    const tienda = await crearSubcuentaDePrueba(e.id, {});
    expect((await guardar(e, { titularId: e.id, limite: 9_000_000 })).status).toBe(403);
    expect((await guardar(admin, { titularId: tienda.id, limite: 9_000_000 })).status).toBe(404);
    expect((await guardar(admin, { titularId: e.id, limite: 100 })).status).toBe(400);
    expect((await guardar(admin, { limite: null })).status).toBe(400);
  });
});
