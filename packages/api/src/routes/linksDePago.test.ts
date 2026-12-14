import axios from 'axios';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { encrypt } from '../utils/security';
import { sincronizarEmpresa } from '../utils/sincronizarVentas';
import { esPagoPorLink, itemWebAAviso } from '../utils/ventasWeb';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

let n = 0;
const pago = (extra: Record<string, unknown> = {}) => {
  n += 1;
  return { ticket_number: `8217${String(n).padStart(14, '0')}`, transaction_reference: `lk-${n}-${Math.random().toString(36).slice(2)}`, transaction_status: 'APPROVAL', transaction_type: 'SALE', approved_transaction_amount: 10000, created: Date.now() - 60_000, channel: 'SHOPIFY', ...extra } as Record<string, any>;
};

describe('Smartlinks (Smartlink de Kushki): se separan de las compras de la tienda en línea', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } }); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } }); jest.resetAllMocks(); });

  async function cool() {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    const web = await crearSubcuentaDePrueba(e.id, { nombre: 'Página web' } as any);
    await prisma.comercioKushkiOne.create({ data: { userId: web.id, businessCodeCif: encrypt('llave-privada-web-123456789'), canal: 'web' } });
    return { e, web };
  }
  const respuesta = (items: object[]) => http.get.mockResolvedValue({ data: { data: items } });
  const hace1h = () => Date.now() - 3_600_000;
  const resumen = async (u: any) => (await request(app).get('/api/datafonos/resumen').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(u)}`)).body;

  it('reconoce el canal WEBCHECKOUT como link de pago y SHOPIFY como tienda en línea', () => {
    expect(esPagoPorLink(itemWebAAviso({ channel: 'WEBCHECKOUT' }))).toBe(true);
    expect(esPagoPorLink(itemWebAAviso({ channel: 'SHOPIFY' }))).toBe(false);
    expect(esPagoPorLink(itemWebAAviso({}))).toBe(false);
  });

  it('un pago por link queda en "Smartlink" y uno de Shopify en "Página web"; Mis ventas los cuenta por separado', async () => {
    const { e, web } = await cool();
    respuesta([pago({ channel: 'SHOPIFY', approved_transaction_amount: 50000 }), pago({ channel: 'WEBCHECKOUT', approved_transaction_amount: 10000 })]);
    expect(await sincronizarEmpresa(web.id, { desdeMs: hace1h() })).toMatchObject({ ventas: 2, errores: 0 });

    const link = await prisma.terminalKushki.findFirstOrThrow({ where: { serial: { startsWith: 'LINK-' } } });
    expect(link).toMatchObject({ alias: 'Smartlink', sedeId: web.id });
    expect(Number((await prisma.cobroDatafono.findFirstOrThrow({ where: { terminalId: link.id } })).monto)).toBe(10000);
    expect((await prisma.transaction.findFirstOrThrow({ where: { categoria: 'pago_web', montoBruto: 10000 } })).descripcion).toBe('Pago por Smartlink · Smartlink');

    const r = await resumen(e);
    expect(r.porCanal.web.bruto).toBe(50000);
    expect(r.porCanal.link.bruto).toBe(10000);
    expect(r.tiendas[0].terminales.map((t: any) => t.canal).sort()).toEqual(['link', 'web']);
  });

  it('un pago por link que ya estaba registrado como "Página web" se pasa a "Smartlink" sin acreditarlo otra vez', async () => {
    const { e, web } = await cool();
    const p = pago({ approved_transaction_amount: 10000 });
    respuesta([{ ...p, channel: undefined }]); // antes de separar: sin canal, quedó como página web
    await sincronizarEmpresa(web.id, { desdeMs: hace1h() });
    const saldo = Number((await prisma.wallet.findUniqueOrThrow({ where: { userId: e.id } })).saldo);

    respuesta([{ ...p, channel: 'WEBCHECKOUT' }]);
    expect(await sincronizarEmpresa(web.id, { desdeMs: hace1h() })).toMatchObject({ ventas: 0, repetidas: 1 });
    expect(Number((await prisma.wallet.findUniqueOrThrow({ where: { userId: e.id } })).saldo)).toBe(saldo);
    const cobro = await prisma.cobroDatafono.findFirstOrThrow({ include: { terminal: true } });
    expect(cobro.terminal.serial.startsWith('LINK-')).toBe(true);
    const tx = await prisma.transaction.findFirstOrThrow({ where: { categoria: 'pago_web' } });
    expect(tx.descripcion).toBe('Pago por Smartlink · Smartlink');
    expect((tx.metadata as any).terminal).toBe(cobro.terminal.serial);
  });

  it('el Dashboard de admin muestra los Smartlinks aparte de la página web', async () => {
    const { web } = await cool();
    respuesta([pago({ channel: 'SHOPIFY', approved_transaction_amount: 50000 }), pago({ channel: 'WEBCHECKOUT', approved_transaction_amount: 10000 })]);
    await sincronizarEmpresa(web.id, { desdeMs: hace1h() });
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const m = (await request(app).get('/api/admin/metrics').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(admin)}`)).body.metricas;
    expect(m.por_tipo.web).toEqual({ cantidad: 1, monto: 50000 });
    expect(m.por_tipo.smartlink).toEqual({ cantidad: 1, monto: 10000 });
    const k = (await request(app).get('/api/admin/kushki/pagos').query({ periodo: 'hoy' }).set('Authorization', `Bearer ${tokenPara(admin)}`)).body;
    expect(k.canales).toMatchObject({ web: { cobros: 1, bruto: 50000 }, link: { cobros: 1, bruto: 10000 }, datafono: { cobros: 0 }, qr: { cobros: 0 } });
  });
});
