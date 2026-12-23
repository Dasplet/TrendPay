import axios from 'axios';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';

// Ningún paso de la cuenta demo puede llamar a Kushki ni a un banco: cualquier llamada HTTP haría fallar la prueba
jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

const CEDULA = '900123456';
const auth = (u: { id: string; cedula: string; nombre: string; rol: string }) => ({ Authorization: `Bearer ${tokenPara(u)}` });

async function saldoDe(titularId: string) {
  return Number((await prisma.wallet.findUnique({ where: { userId: titularId } }))!.saldo);
}
// El saldo tiene que ser exactamente la suma de lo que movió cada movimiento (saldo después − saldo antes)
async function cuadra(titularId: string) {
  const w = await prisma.wallet.findUnique({ where: { userId: titularId }, include: { transactions: true } });
  const efecto = w!.transactions.reduce((s, t) => s + Number(t.saldoDespues) - Number(t.saldoAntes), 0);
  return Math.round(efecto) === Math.round(Number(w!.saldo));
}
// Mueve hacia atrás la hora de un pago o cobro: así ya "pasaron" los segundos que tarda en llegar el pago ficticio
const hace = (seg: number) => new Date(Date.now() - seg * 1000);

describe('Cuenta demo: dinero ficticio, aislada de Kushki, de los bancos y de las cifras del panel', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); jest.resetAllMocks(); });

  async function crearDemo() {
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const r = await request(app).post('/api/demo/admin').set(auth(admin)).send({ cedula: CEDULA, nombre: 'Café Demo', pin: '1357' });
    expect(r.status).toBe(201);
    const titular = await prisma.user.findUniqueOrThrow({ where: { cedula: CEDULA } });
    const centro = await prisma.user.findUniqueOrThrow({ where: { cedula: `${CEDULA}01` } });
    return { admin, titular, centro };
  }

  it('crea la empresa demo con su tienda, datáfonos e historial de ejemplo, y no aparece en el panel', async () => {
    const real = await crearUsuarioDePrueba({ saldo: 50_000, nombre: 'Cliente real' });
    const { admin, titular, centro } = await crearDemo();

    expect(titular).toMatchObject({ esDemo: true, cuentaPadreId: null, kycVerificado: true });
    expect(centro).toMatchObject({ esDemo: true, cuentaPadreId: titular.id, nombre: 'Tienda Centro' });
    expect(await prisma.user.count({ where: { cuentaPadreId: titular.id } })).toBe(1);
    expect(titular.correo).toMatch(/\.invalid$/); // no se pide correo: lleva uno que no existe
    expect(await prisma.terminalKushki.count({ where: { titularId: titular.id } })).toBe(2);
    expect(await saldoDe(titular.id)).toBeGreaterThan(0);
    expect(await prisma.transaction.count({ where: { wallet: { userId: titular.id } } })).toBeGreaterThan(20);
    expect(await cuadra(titular.id)).toBe(true);

    // El panel de administración no la cuenta en nada
    const m = (await request(app).get('/api/admin/metrics').set(auth(admin))).body.metricas;
    expect(m.saldo_plataforma).toBe(50_000);
    expect(m.total_volumen).toBe(0);
    expect(m.retiros_resumen.hechos.cantidad).toBe(0);
    const usuarios = (await request(app).get('/api/admin/users').set(auth(admin))).body.usuarios;
    expect(usuarios.map((u: any) => u.cedula)).not.toContain(CEDULA);
    expect(usuarios.map((u: any) => u.cedula)).toContain(real.cedula);
    expect((await request(app).get('/api/admin/transactions').set(auth(admin))).body.transacciones).toHaveLength(0);
    const conc = (await request(app).get('/api/admin/conciliacion').set(auth(admin))).body;
    expect(conc.saldo).toBe(50_000);
    expect((await request(app).get('/api/datafonos/admin/terminales').set(auth(admin))).status).toBe(200);
    expect((await request(app).get('/api/demo/admin').set(auth(admin))).body.cuentas).toEqual([expect.objectContaining({ cedula: CEDULA, sedes: [expect.objectContaining({ cedula: `${CEDULA}01`, nombre: 'Tienda Centro' })] })]);
    expect(http.post).not.toHaveBeenCalled();
    expect(http.get).not.toHaveBeenCalled();
  });

  it('cobro con QR: muestra un QR de ejemplo y el pago ficticio llega a los pocos segundos con su comisión', async () => {
    const { titular, centro } = await crearDemo();
    expect((await request(app).get('/api/kushki/metodos').set(auth(centro))).body.breb).toBe(true);
    const antes = await saldoDe(titular.id);

    const r = await request(app).post('/api/kushki/consignar/breb/iniciar').set(auth(centro)).send({ monto: 20_000 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, demo: true, qr: null });
    expect(r.body.token).toMatch(/^DEMO-/);

    // Recién creado sigue pendiente
    expect((await request(app).post('/api/kushki/consignar/pse/confirmar').set(auth(centro)).send({ token: r.body.token })).body.estado).toBe('pendiente');
    await prisma.kushkiPayment.update({ where: { reference: r.body.token }, data: { createdAt: hace(10) } });
    const c = await request(app).post('/api/kushki/consignar/pse/confirmar').set(auth(centro)).send({ token: r.body.token });
    expect(c.body.estado).toBe('completado');
    expect(await saldoDe(titular.id)).toBe(antes + r.body.neto);
    expect(await cuadra(titular.id)).toBe(true);

    // Un QR cancelado no se paga nunca
    const q2 = await request(app).post('/api/kushki/consignar/breb/iniciar').set(auth(centro)).send({ monto: 5_000 });
    expect((await request(app).post('/api/kushki/consignar/breb/cancelar').set(auth(centro)).send({ token: q2.body.token })).body.estado).toBe('cancelado');
    await prisma.kushkiPayment.update({ where: { reference: q2.body.token }, data: { createdAt: hace(10) } });
    expect((await request(app).post('/api/kushki/consignar/pse/confirmar').set(auth(centro)).send({ token: q2.body.token })).body.estado).toBe('rechazado');

    // Tarjeta y PSE no se pueden simular
    expect((await request(app).post('/api/kushki/consignar/pse/iniciar').set(auth(titular)).send({})).status).toBe(403);
    expect(http.post).not.toHaveBeenCalled();
    expect(http.get).not.toHaveBeenCalled();
  });

  it('cobro y reembolso con datáfono: el datáfono ficticio aprueba solo y el reembolso se aplica de inmediato', async () => {
    const { titular, centro } = await crearDemo();
    const t = await request(app).get('/api/datafonos/terminales').set(auth(centro));
    expect(t.body.disponible).toBe(true);
    const terminal = t.body.terminales[0];
    const antes = await saldoDe(titular.id);

    const r = await request(app).post('/api/datafonos/cobros').set(auth(centro)).send({ terminalId: terminal.id, monto: 50_000 });
    expect(r.status).toBe(201);
    expect((await request(app).get(`/api/datafonos/cobros/${r.body.cobro.id}`).set(auth(centro))).body.cobro.estado).toBe('pendiente');
    await prisma.cobroDatafono.update({ where: { id: r.body.cobro.id }, data: { createdAt: hace(10) } });
    expect((await request(app).get(`/api/datafonos/cobros/${r.body.cobro.id}`).set(auth(centro))).body.cobro.estado).toBe('aprobado');
    const despuesCobro = await saldoDe(titular.id);
    expect(despuesCobro).toBeGreaterThan(antes);

    const re = await request(app).post(`/api/datafonos/cobros/${r.body.cobro.id}/reembolsar`).set(auth(titular)).send({});
    expect(re.status).toBe(202);
    expect(re.body.cobro.estado).toBe('reembolsado');
    expect(await saldoDe(titular.id)).toBe(antes);
    expect(await cuadra(titular.id)).toBe(true);
    expect(http.post).not.toHaveBeenCalled();
    expect(http.get).not.toHaveBeenCalled();
  });

  it('retiro: queda enviado de inmediato, sin banco, y no aparece en los retiros del administrador', async () => {
    const { admin, titular } = await crearDemo();
    const antes = await saldoDe(titular.id);
    const r = await request(app).post('/api/withdrawals').set(auth(titular)).send({ bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', numeroCuenta: '00012345678', cedulaTitular: CEDULA, nombreTitular: 'Café Demo', concepto: 'Prueba', monto: 100_000 });
    expect(r.status).toBe(201);
    expect(r.body.estado).toBe('procesado');
    expect(await saldoDe(titular.id)).toBe(antes - 100_000);
    expect(await cuadra(titular.id)).toBe(true);
    expect((await request(app).get('/api/withdrawals/pending').set(auth(admin))).body.retiros).toHaveLength(0);
    expect((await request(app).get('/api/withdrawals').set(auth(admin))).body.retiros).toHaveLength(0);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('reiniciar: la demo vuelve a su historial de ejemplo; una cuenta real nunca se puede reiniciar', async () => {
    const { admin, titular, centro } = await crearDemo();
    const inicial = await prisma.transaction.count({ where: { wallet: { userId: titular.id } } });
    await request(app).post('/api/withdrawals').set(auth(titular)).send({ bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', numeroCuenta: '00012345678', cedulaTitular: CEDULA, nombreTitular: 'Café Demo', concepto: 'Prueba', monto: 100_000 });
    expect(await prisma.transaction.count({ where: { wallet: { userId: titular.id } } })).toBe(inicial + 1);

    expect((await request(app).post('/api/demo/reiniciar').set(auth(centro))).status).toBe(403); // una tienda no la reinicia
    expect((await request(app).post('/api/demo/reiniciar').set(auth(titular))).status).toBe(200);
    expect(await prisma.transaction.count({ where: { wallet: { userId: titular.id } } })).toBe(inicial);
    expect(await cuadra(titular.id)).toBe(true);

    const real = await crearUsuarioDePrueba({ saldo: 80_000 });
    await prisma.transaction.create({ data: { walletId: (await prisma.wallet.findUniqueOrThrow({ where: { userId: real.id } })).id, userId: real.id, codigo: 'DEP-REAL01', categoria: 'consigna', descripcion: 'Real', montoBruto: 80_000, montoNeto: 80_000, saldoAntes: 0, saldoDespues: 80_000 } });
    expect((await request(app).post('/api/demo/reiniciar').set(auth(real))).status).toBe(403);
    expect((await request(app).post(`/api/demo/admin/${real.id}/reiniciar`).set(auth(admin))).status).toBe(404);
    expect(await saldoDe(real.id)).toBe(80_000);
    expect(await prisma.transaction.count({ where: { userId: real.id } })).toBe(1);
  });

  it('eliminar: borra la demo y su tienda por completo, libera la cédula y nunca toca una cuenta real', async () => {
    const { admin, titular, centro } = await crearDemo();
    const real = await crearUsuarioDePrueba({ saldo: 80_000 });
    const eliminar = (id: string, quien: Parameters<typeof auth>[0] = admin) => request(app).delete(`/api/demo/admin/${id}`).set(auth(quien));

    expect((await eliminar(titular.id, titular)).status).toBe(403); // solo un administrador
    expect((await eliminar(real.id)).status).toBe(404);
    expect((await eliminar(centro.id)).status).toBe(404); // se borra la empresa entera, no una tienda suelta
    expect(await saldoDe(real.id)).toBe(80_000);

    // Una cuenta real asociada a la demo impide borrar, y no se borra nada a medias
    await prisma.user.update({ where: { id: real.id }, data: { cuentaPadreId: titular.id } });
    expect((await eliminar(titular.id)).status).toBe(409);
    expect(await prisma.transaction.count({ where: { wallet: { userId: titular.id } } })).toBeGreaterThan(0);
    await prisma.user.update({ where: { id: real.id }, data: { cuentaPadreId: null } });

    const r = await eliminar(titular.id);
    expect(r.status).toBe(200);
    expect(r.body.cuentas).toHaveLength(0);
    const ids = [titular.id, centro.id];
    expect(await prisma.user.count({ where: { id: { in: ids } } })).toBe(0);
    expect(await prisma.transaction.count({ where: { userId: { in: ids } } })).toBe(0);
    expect(await prisma.terminalKushki.count({ where: { titularId: titular.id } })).toBe(0);
    expect(await prisma.user.count({ where: { id: real.id } })).toBe(1);
    expect((await eliminar(titular.id)).status).toBe(404);

    const otra = await request(app).post('/api/demo/admin').set(auth(admin)).send({ cedula: CEDULA, nombre: 'Otra demo', pin: '2468' });
    expect(otra.status).toBe(201);
  });

  it('no permite crear una demo con una cédula que ya existe', async () => {
    const { admin } = await crearDemo();
    const r = await request(app).post('/api/demo/admin').set(auth(admin)).send({ cedula: CEDULA, nombre: 'Otra demo', pin: '2468' });
    expect(r.status).toBe(400);
  });
});
