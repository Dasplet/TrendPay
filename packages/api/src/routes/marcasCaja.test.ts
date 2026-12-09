import axios from 'axios';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { encrypt } from '../utils/security';
import { sincronizarEmpresa } from '../utils/sincronizarVentas';
import { emparejarMarcas } from '../utils/marcasCaja';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

let n = 0;
// Venta tal como la trae la consulta de la empresa (sin serial del aparato), hecha hace `haceMs`
const venta = (monto: number, haceMs = 60_000) => {
  n += 1;
  return {
    transaction_reference: `ref-caja-${n}-${Math.random().toString(36).slice(2)}`, ticket_number: `2249${String(n).padStart(14, '0')}`,
    transaction_status: 'APPROVAL', transaction_type: 'SALE', approved_transaction_amount: monto, request_amount: monto,
    created: Date.now() - haceMs,
  } as Record<string, any>;
};

describe('Modo caja: el cajero anota la venta en el datáfono y TrendPay la pasa a esa caja', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } }); await prisma.$disconnect(); });
  beforeEach(async () => {
    await limpiarBaseDeDatos();
    await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } });
    jest.resetAllMocks();
  });

  // Cool Company con San Juan (Caja 1) y Pioneros (Caja 4); los aparatos de cada tienda usan la cuenta de la tienda
  async function escenario() {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    await prisma.comercioKushkiOne.create({ data: { userId: e.id, businessCodeCif: encrypt('llave-de-la-branch') } });
    const sanJuan = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    const pioneros = await crearSubcuentaDePrueba(e.id, { permisoRecargar: true });
    const caja1 = await prisma.terminalKushki.create({ data: { serial: 'P3F6P624J0101', alias: 'Caja 1', titularId: e.id, sedeId: sanJuan.id } });
    const caja4 = await prisma.terminalKushki.create({ data: { serial: 'P3F6P624J0244', alias: 'Caja 4', titularId: e.id, sedeId: pioneros.id } });
    await sincronizarEmpresa(e.id); // primera vez: solo marca desde cuándo
    return { e, sanJuan, pioneros, caja1, caja4 };
  }

  // Llegan ventas de Kushki (sin aparato): quedan "sin identificar"
  async function llegan(titularId: string, ...ventas: Record<string, any>[]) {
    http.post.mockResolvedValue({ data: { items: ventas } });
    await sincronizarEmpresa(titularId);
  }

  const cobroDe = (v: Record<string, any>) => prisma.cobroDatafono.findFirstOrThrow({ where: { ticketNumber: v.ticket_number }, include: { terminal: true } });
  const anotar = (usuario: Parameters<typeof tokenPara>[0], terminalId: string, monto: number) =>
    request(app).post('/api/datafonos/caja/ventas').set('Authorization', `Bearer ${tokenPara(usuario)}`).send({ terminalId, monto });

  it('anotada antes de que llegue la venta: se empareja cuando Kushki la trae, sin tocar el saldo', async () => {
    const { e, sanJuan, caja1 } = await escenario();
    const r = await anotar(sanJuan, caja1.id, 30000);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, caja: 'Caja 1', marca: { monto: 30000, identificada: false } });

    const v = venta(30000, 30_000);
    await llegan(e.id, v);
    const saldoAntes = Number((await prisma.wallet.findUnique({ where: { userId: e.id } }))!.saldo);
    expect((await cobroDe(v)).terminal.serial.startsWith('SIN-IDENTIFICAR')).toBe(true);

    expect(await emparejarMarcas(e.id)).toBe(1);
    const cobro = await cobroDe(v);
    expect(cobro.terminal.alias).toBe('Caja 1');
    expect(cobro.userId).toBe(sanJuan.id);
    const tx = await prisma.transaction.findFirstOrThrow({ where: { categoria: 'datafono', metadata: { path: ['cobroId'], equals: cobro.id } } });
    expect(tx).toMatchObject({ sedeId: sanJuan.id, descripcion: 'Cobro con datáfono · Caja 1' });
    expect((tx.metadata as any).identificadoPor).toBe('marca_de_caja');
    expect(Number((await prisma.wallet.findUnique({ where: { userId: e.id } }))!.saldo)).toBe(saldoAntes);

    // El cajero ve que ya quedó; repetir no hace nada
    const lista = await request(app).get('/api/datafonos/caja/ventas').query({ terminalId: caja1.id }).set('Authorization', `Bearer ${tokenPara(sanJuan)}`);
    expect(lista.body.marcas).toEqual([expect.objectContaining({ monto: 30000, identificada: true })]);
    expect(await emparejarMarcas(e.id)).toBe(0);
  });

  it('anotada después de que llegó la venta: queda en su caja de una vez', async () => {
    const { e, pioneros, caja4 } = await escenario();
    const v = venta(45000, 2 * 60_000);
    await llegan(e.id, v);
    const r = await anotar(pioneros, caja4.id, 45000);
    expect(r.body.marca.identificada).toBe(true);
    const cobro = await cobroDe(v);
    expect(cobro.terminal.alias).toBe('Caja 4');
    expect(cobro.userId).toBe(pioneros.id);
  });

  it('dos ventas del mismo valor en cajas distintas se reparten por la hora más cercana', async () => {
    const { e, sanJuan, pioneros, caja1, caja4 } = await escenario();
    const temprano = venta(20000, 10 * 60_000);
    const reciente = venta(20000, 60_000);
    await llegan(e.id, temprano, reciente);
    // Caja 1 anotó hace 9 minutos (justo después de la primera); Caja 4 anota ahora (justo después de la segunda)
    await prisma.marcaVentaCaja.create({ data: { titularId: e.id, terminalId: caja1.id, registradaPor: sanJuan.id, monto: 20000, createdAt: new Date(Date.now() - 9 * 60_000) } });
    await anotar(pioneros, caja4.id, 20000);
    await emparejarMarcas(e.id);
    expect((await cobroDe(temprano)).terminal.alias).toBe('Caja 1');
    expect((await cobroDe(reciente)).terminal.alias).toBe('Caja 4');
  });

  it('no empareja otro valor ni una venta de hace mucho', async () => {
    const { e, sanJuan, caja1 } = await escenario();
    const otroValor = venta(15000, 60_000);
    const vieja = venta(18000, 60 * 60_000);
    await llegan(e.id, otroValor, vieja);
    expect((await anotar(sanJuan, caja1.id, 16000)).body.marca.identificada).toBe(false);
    expect((await anotar(sanJuan, caja1.id, 18000)).body.marca.identificada).toBe(false);
    expect((await cobroDe(otroValor)).terminal.serial.startsWith('SIN-IDENTIFICAR')).toBe(true);
    expect((await cobroDe(vieja)).terminal.serial.startsWith('SIN-IDENTIFICAR')).toBe(true);
  });

  it('solo deja anotar en un datáfono real de la propia tienda, con un monto válido', async () => {
    const { e, sanJuan, caja1, caja4 } = await escenario();
    await llegan(e.id, venta(10000));
    const sin = await prisma.terminalKushki.findFirstOrThrow({ where: { titularId: e.id, serial: { startsWith: 'SIN-IDENTIFICAR' } } });
    expect((await anotar(sanJuan, caja4.id, 10000)).status).toBe(404); // Caja 4 es de Pioneros
    expect((await anotar(sanJuan, sin.id, 10000)).status).toBe(404);   // el "sin identificar" no es una caja
    expect((await anotar(sanJuan, caja1.id, 10)).status).toBe(400);
    const otraEmpresa = await crearUsuarioDePrueba({ saldo: 0 });
    expect((await anotar(otraEmpresa, caja1.id, 10000)).status).toBe(404); // datáfono de otra empresa

    // La lista de datáfonos marca cuáles no se pueden elegir como caja
    const t = await request(app).get('/api/datafonos/terminales').set('Authorization', `Bearer ${tokenPara(e)}`);
    const porAlias = Object.fromEntries(t.body.terminales.map((x: any) => [x.alias, x.virtual]));
    expect(porAlias['Caja 1']).toBe(false);
    expect(Object.values(porAlias)).toContain(true);
  });

  it('una anotación equivocada se puede borrar mientras no se haya emparejado', async () => {
    const { e, sanJuan, caja1 } = await escenario();
    const token = tokenPara(sanJuan);
    const mala = await anotar(sanJuan, caja1.id, 99000);
    expect((await request(app).delete(`/api/datafonos/caja/ventas/${mala.body.marca.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(200);

    await llegan(e.id, venta(12000));
    const buena = await anotar(sanJuan, caja1.id, 12000);
    expect(buena.body.marca.identificada).toBe(true);
    expect((await request(app).delete(`/api/datafonos/caja/ventas/${buena.body.marca.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(409);
  });
});
