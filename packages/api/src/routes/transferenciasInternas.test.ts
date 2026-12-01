import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';

// Enviar y el QR de TrendPay están apagados: se responde 410 sin tocar la billetera, aunque el usuario esté autenticado y tenga saldo.
describe('Transferencias internas apagadas', () => {
  const anterior = process.env.PERMITIR_TRANSFERENCIAS_INTERNAS;
  beforeEach(async () => { await limpiarBaseDeDatos(); process.env.PERMITIR_TRANSFERENCIAS_INTERNAS = 'false'; });
  afterEach(() => { process.env.PERMITIR_TRANSFERENCIAS_INTERNAS = anterior; });
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });

  it('enviar y las rutas del QR de TrendPay responden 410 y no mueven dinero', async () => {
    const origen = await crearUsuarioDePrueba({ saldo: 50000 });
    const destino = await crearUsuarioDePrueba({ saldo: 0 });
    const auth = { Authorization: `Bearer ${tokenPara(origen)}` };

    const respuestas = await Promise.all([
      request(app).post('/api/wallet/enviar').set(auth).send({ destino: destino.cedula, monto: 10000 }),
      request(app).post('/api/wallet/qr/generar').set(auth).send({ monto: 10000 }),
      request(app).get('/api/wallet/qr/personal').set(auth),
      request(app).get('/api/wallet/qr/abc123').set(auth),
      request(app).post('/api/wallet/qr/abc123/pagar').set(auth).send({ monto: 10000 }),
    ]);
    for (const r of respuestas) {
      expect(r.status).toBe(410);
      expect(r.body.ok).toBe(false);
    }

    expect(Number((await prisma.wallet.findUnique({ where: { userId: origen.id } }))!.saldo)).toBe(50000);
    expect(Number((await prisma.wallet.findUnique({ where: { userId: destino.id } }))!.saldo)).toBe(0);
  });
});
