import axios from 'axios';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { encrypt } from '../utils/security';
import { sincronizarEmpresa } from '../utils/sincronizarVentas';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

let n = 0;
// Venta tal como la devuelve la consulta de ventas de Kushki: sin el serial del aparato
const venta = (monto: number) => {
  n += 1;
  return {
    transaction_reference: `ref-c-${n}-${Math.random().toString(36).slice(2)}`, ticket_number: `2249${String(n).padStart(14, '0')}`,
    transaction_status: 'APPROVAL', transaction_type: 'SALE', approved_transaction_amount: monto, request_amount: monto,
    created: Date.now() - 600_000 + n * 1000,
  } as Record<string, any>;
};

// Caso Cool Company: las ventas de San Juan y Pioneros llegan por la llave de San Juan, mezcladas y sin aparato. Pioneros (con
// datáfono pero sin llave propia) las ve también; una tienda sin datáfonos no.
describe('Tienda sin llave propia de Kushki: ve las ventas sin identificar de su empresa', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } }); await prisma.$disconnect(); });
  beforeEach(async () => {
    await limpiarBaseDeDatos();
    await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } });
    jest.resetAllMocks();
  });

  it('Pioneros ve en Mis ventas, el resumen y el historial las ventas que entraron por la llave de San Juan', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const sanJuan = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    const pioneros = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    const otra = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true }); // sin datáfonos
    await prisma.comercioKushkiOne.create({ data: { userId: sanJuan.id, businessCodeCif: encrypt('llave-de-san-juan') } });
    await prisma.terminalKushki.create({ data: { serial: 'P3F6P624J0101', alias: 'Caja 1', titularId: e.id, sedeId: sanJuan.id } });
    await prisma.terminalKushki.create({ data: { serial: 'P3F6P624J0244', alias: 'Caja 1', titularId: e.id, sedeId: pioneros.id } });

    await sincronizarEmpresa(sanJuan.id); // primera vez: solo marca desde cuándo
    http.post.mockResolvedValue({ data: { items: [venta(30000), venta(20000)] } });
    expect(await sincronizarEmpresa(sanJuan.id)).toMatchObject({ ventas: 2, sinAparato: 2 });

    const cobrosDe = async (u: typeof pioneros) => (await request(app).get('/api/datafonos/cobros').set('Authorization', `Bearer ${tokenPara(u)}`)).body.cobros.filter((c: any) => c.canal === 'datafono');
    const resumenDe = async (u: typeof pioneros) => (await request(app).get('/api/datafonos/resumen?periodo=hoy').set('Authorization', `Bearer ${tokenPara(u)}`)).body;
    const historialDe = async (u: typeof pioneros) => (await request(app).get('/api/wallet/history?periodo=hoy').set('Authorization', `Bearer ${tokenPara(u)}`)).body.transacciones.filter((t: any) => t.categoria === 'datafono');

    expect(await cobrosDe(sanJuan)).toHaveLength(2);
    expect(await cobrosDe(pioneros)).toHaveLength(2);
    expect((await resumenDe(pioneros)).porCanal.datafono).toMatchObject({ cobros: 2, bruto: 50000 });
    expect(await historialDe(pioneros)).toHaveLength(2);

    // Una tienda sin datáfonos no ve las ventas de otras
    expect(await cobrosDe(otra)).toHaveLength(0);
    expect(await historialDe(otra)).toHaveLength(0);

    // Si Pioneros recibe su propia llave de Kushki, sus ventas llegan por ella y deja de ver las de San Juan
    await prisma.comercioKushkiOne.create({ data: { userId: pioneros.id, businessCodeCif: encrypt('llave-de-pioneros') } });
    expect(await cobrosDe(pioneros)).toHaveLength(0);
  });
});
