import axios from 'axios';
import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';
import { encrypt } from '../utils/security';
import { sincronizarEmpresa } from '../utils/sincronizarVentas';
import { identificarDatafonos } from '../utils/identificarDatafonos';
import { firmarAvisoDePrueba } from '../utils/kushkiWebhook';
import { infoTerminal } from '../utils/kushkiOne';
import { prepararSolicitud } from '../utils/kushkiOneAuth';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

const LLAVE = 'llave-privada-de-la-branch-card-present';
const CAJA_SAN_JUAN = 'P3F6P624J0101';
const CAJA_PIONEROS = 'P3F6P624J0244';
let n = 0;
// Venta tal como la devuelve la consulta de la empresa (pos-analytics): sin serial del aparato
const venta = (monto: number) => {
  n += 1;
  return {
    transaction_reference: `ref-${n}-${Math.random().toString(36).slice(2)}`, ticket_number: `1149${String(n).padStart(14, '0')}`,
    transaction_status: 'APPROVAL', transaction_type: 'SALE', approved_transaction_amount: monto, request_amount: monto,
    created: Date.now() - 3_600_000 + n * 1000,
  } as Record<string, any>;
};

describe('Identificar en qué datáfono se hizo cada venta (consulta por serial)', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } }); await prisma.$disconnect(); });
  beforeEach(async () => {
    await limpiarBaseDeDatos();
    await prisma.config.deleteMany({ where: { clave: { startsWith: 'ventas_pos_desde_' } } });
    jest.resetAllMocks();
  });

  // Empresa con dos tiendas (San Juan y Pioneros), un datáfono en cada una y tres ventas que entraron "sin identificar"
  async function escenario() {
    const e = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Cool Company' });
    await prisma.comercioKushkiOne.create({ data: { userId: e.id, businessCodeCif: encrypt(LLAVE) } });
    const sanJuan = await crearSubcuentaDePrueba(e.id, {});
    const pioneros = await crearSubcuentaDePrueba(e.id, {});
    await prisma.terminalKushki.create({ data: { serial: CAJA_SAN_JUAN, alias: 'Caja 1', titularId: e.id, sedeId: sanJuan.id } });
    await prisma.terminalKushki.create({ data: { serial: CAJA_PIONEROS, alias: 'Caja 4', titularId: e.id, sedeId: pioneros.id } });

    await sincronizarEmpresa(e.id); // primera vez: solo marca desde cuándo
    const [a, b, c] = [venta(30000), venta(20000), venta(10000)];
    http.post.mockResolvedValue({ data: { items: [a, b, c] } });
    const r = await sincronizarEmpresa(e.id);
    expect(r).toMatchObject({ ventas: 3, sinAparato: 3 });
    return { e, sanJuan, pioneros, a, b, c };
  }

  const movimientoDe = async (ticket: string) => {
    const cobro = await prisma.cobroDatafono.findFirstOrThrow({ where: { ticketNumber: ticket }, include: { terminal: true } });
    const tx = await prisma.transaction.findFirstOrThrow({ where: { categoria: 'datafono', metadata: { path: ['cobroId'], equals: cobro.id } } });
    return { cobro, tx };
  };
  const saldoDe = async (id: string) => Number((await prisma.wallet.findUnique({ where: { userId: id } }))!.saldo);

  // Kushki One responde por aparato: cada serial devuelve solo sus transacciones
  const porSerial = (respuestas: Record<string, object[] | Error>) => http.post.mockImplementation((async (url: string) => {
    const serial = Object.keys(respuestas).find((s) => url.includes(`/terminal/v1/${s}/`));
    const r = serial ? respuestas[serial] : [];
    if (r instanceof Error) throw r;
    return { data: { items: r } };
  }) as any);

  it('pasa cada venta a su datáfono y a su tienda según el ticket o la referencia, sin tocar el saldo', async () => {
    const { e, sanJuan, pioneros, a, b, c } = await escenario();
    const saldoAntes = await saldoDe(e.id);
    porSerial({
      [CAJA_SAN_JUAN]: [{ ticket_number: a.ticket_number, transaction_type: 'SALE', transaction_status: 'APPROVAL' }],
      [CAJA_PIONEROS]: [{ transaction_reference: b.transaction_reference, transaction_type: 'SALE', transaction_status: 'APPROVAL' }],
    });

    const r = await identificarDatafonos(e.id, Date.now() - 86_400_000);
    expect(r).toMatchObject({ pendientes: 3, identificadas: 2, sinCoincidencia: 1 });
    expect(r.porDatafono).toEqual(expect.arrayContaining([
      expect.objectContaining({ serial: CAJA_SAN_JUAN, identificadas: 1 }),
      expect.objectContaining({ serial: CAJA_PIONEROS, identificadas: 1 }),
    ]));

    // Se le preguntó a cada aparato por su serial, por la consulta en línea de Kushki One, con fechas en milisegundos
    const urls = http.post.mock.calls.map((llamada) => String(llamada[0]));
    expect(urls.some((u) => u.endsWith(`/terminal/v1/${CAJA_SAN_JUAN}/sync/transaction_search_online`))).toBe(true);
    expect(urls.some((u) => u.endsWith(`/terminal/v1/${CAJA_PIONEROS}/sync/transaction_search_online`))).toBe(true);

    const deA = await movimientoDe(a.ticket_number);
    expect(deA.cobro.terminal.serial).toBe(CAJA_SAN_JUAN);
    expect(deA.cobro.userId).toBe(sanJuan.id);
    expect(deA.tx).toMatchObject({ sedeId: sanJuan.id, userId: sanJuan.id, descripcion: 'Cobro con datáfono · Caja 1' });
    expect((deA.tx.metadata as any).terminal).toBe(CAJA_SAN_JUAN);
    expect((deA.tx.metadata as any).ticketNumber).toBe(a.ticket_number); // lo demás del movimiento se conserva

    const deB = await movimientoDe(b.ticket_number);
    expect(deB.cobro.terminal.serial).toBe(CAJA_PIONEROS);
    expect(deB.tx).toMatchObject({ sedeId: pioneros.id, descripcion: 'Cobro con datáfono · Caja 4' });

    // La que ningún aparato reconoce sigue sin identificar
    const deC = await movimientoDe(c.ticket_number);
    expect(deC.cobro.terminal.serial.startsWith('SIN-IDENTIFICAR')).toBe(true);
    expect(deC.tx.sedeId).toBeNull();

    // El dinero no se mueve: mismo saldo y mismos montos
    expect(await saldoDe(e.id)).toBe(saldoAntes);
    expect(Number(deA.tx.montoBruto)).toBe(30000);

    // Repetirlo no cambia nada: ya no quedan pendientes salvo la que no coincide
    const otra = await identificarDatafonos(e.id, Date.now() - 86_400_000);
    expect(otra).toMatchObject({ pendientes: 1, identificadas: 0, sinCoincidencia: 1 });
  });

  it('un datáfono que no responde no frena a los demás', async () => {
    const { e, a } = await escenario();
    porSerial({
      [CAJA_SAN_JUAN]: [{ ticket_number: a.ticket_number }],
      [CAJA_PIONEROS]: new Error('Kushki no pudo comunicarse con el datáfono a tiempo'),
    });
    const r = await identificarDatafonos(e.id, Date.now() - 86_400_000);
    expect(r).toMatchObject({ identificadas: 1, sinCoincidencia: 2 });
    expect(r.porDatafono.find((d) => d.serial === CAJA_PIONEROS)?.error).toContain('no pudo comunicarse');
  });

  it('sin ventas sin identificar no le pregunta nada a Kushki', async () => {
    const e = await crearUsuarioDePrueba({ saldo: 0 });
    await prisma.terminalKushki.create({ data: { serial: CAJA_SAN_JUAN, alias: 'Caja 1', titularId: e.id } });
    const r = await identificarDatafonos(e.id, Date.now() - 86_400_000);
    expect(r).toMatchObject({ pendientes: 0, identificadas: 0 });
    expect(http.post).not.toHaveBeenCalled();
  });

  describe('aviso de Kushki (webhook) de una venta que la sincronización ya registró sin identificar', () => {
    const SECRETO = 'firma-de-webhooks-de-prueba';
    const enviar = (cuerpo: object) => {
      const textoCuerpo = JSON.stringify(cuerpo);
      return request(app).post('/api/datafonos/webhooks/tarjeta-presente').set('Content-Type', 'application/json').set('X-Kushki-Id', '1795207388')
        .set('X-Kushki-Signature', firmarAvisoDePrueba(textoCuerpo, '1795207388', SECRETO)).send(textoCuerpo);
    };

    it('la pasa a su datáfono y a su tienda sin acreditarla dos veces', async () => {
      const { e, pioneros, a, b } = await escenario();
      await prisma.comercioKushkiOne.update({ where: { userId: e.id }, data: { webhookSecretCif: encrypt(SECRETO) } });
      const saldoAntes = await saldoDe(e.id);

      const res = await enviar({ ...b, pos_details: { terminal_id: CAJA_PIONEROS } });
      expect(res.status).toBe(200);
      const deB = await movimientoDe(b.ticket_number);
      expect(deB.cobro.terminal.serial).toBe(CAJA_PIONEROS);
      expect(deB.tx).toMatchObject({ sedeId: pioneros.id, descripcion: 'Cobro con datáfono · Caja 4' });
      expect(await saldoDe(e.id)).toBe(saldoAntes);
      expect(await prisma.cobroDatafono.count({ where: { ticketNumber: b.ticket_number } })).toBe(1);
      const registro = await prisma.kushkiWebhookLog.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
      expect(registro.detalle).toContain('pasada a su datáfono Caja 4');

      // Una venta que ya tiene datáfono no se cambia aunque llegue repetida
      await enviar({ ...b, pos_details: { terminal_id: CAJA_SAN_JUAN } });
      expect((await movimientoDe(b.ticket_number)).cobro.terminal.serial).toBe(CAJA_PIONEROS);
      // Las demás siguen sin identificar
      expect((await movimientoDe(a.ticket_number)).cobro.terminal.serial.startsWith('SIN-IDENTIFICAR')).toBe(true);
    });
  });

  describe('llave Kushki One (credencial aparte de la de sincronizar)', () => {
    const LLAVE_ONE = 'llave-de-la-credencial-kushki-one';
    const guardar = (token: string, id: string, cuerpo: object) =>
      request(app).put(`/api/datafonos/admin/empresas/${id}/business-code`).set('Authorization', `Bearer ${token}`).send(cuerpo);

    it('el administrador la guarda cifrada en la empresa (no en una tienda) y la lista dice que está guardada', async () => {
      const e = await crearUsuarioDePrueba({ saldo: 0 });
      const tienda = await crearSubcuentaDePrueba(e.id, {});
      await prisma.terminalKushki.create({ data: { serial: CAJA_SAN_JUAN, alias: 'Caja 1', titularId: e.id, sedeId: tienda.id } });
      const token = tokenPara(await crearUsuarioDePrueba({ rol: 'admin' }));

      expect((await guardar(token, e.id, { kushkiOneCode: LLAVE_ONE })).status).toBe(200);
      const c = await prisma.comercioKushkiOne.findUniqueOrThrow({ where: { userId: e.id } });
      expect(c.kushkiOneCodeCif).toBeTruthy();
      expect(c.kushkiOneCodeCif).not.toContain(LLAVE_ONE);
      expect(c.businessCodeCif).toBeNull(); // la llave de sincronizar no se toca

      expect((await guardar(token, tienda.id, { kushkiOneCode: LLAVE_ONE })).status).toBe(400);
      expect((await guardar(token, e.id, { kushkiOneCode: 'con espacios no' })).status).toBe(400);

      const lista = await request(app).get('/api/datafonos/admin/terminales').set('Authorization', `Bearer ${token}`);
      expect(lista.body.empresas.find((x: any) => x.titularId === e.id)).toMatchObject({ kushkiOne: true });
    });

    it('si está guardada, lo que se le manda a los datáfonos se firma con ella y no con la llave de sincronizar', async () => {
      const e = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.comercioKushkiOne.create({ data: { userId: e.id, businessCodeCif: encrypt(LLAVE), kushkiOneCodeCif: encrypt(LLAVE_ONE) } });
      await prisma.terminalKushki.create({ data: { serial: CAJA_SAN_JUAN, alias: 'Caja 1', titularId: e.id } });
      const ahora = 1_795_207_388_000;
      const reloj = jest.spyOn(Date, 'now').mockReturnValue(ahora);
      try {
        http.post.mockResolvedValue({ data: { model: 'P3', serialNumber: CAJA_SAN_JUAN } });
        await infoTerminal(CAJA_SAN_JUAN);
        const opciones = http.post.mock.calls[0][2] as { headers: Record<string, string> };
        expect(opciones.headers.Authorization).toBe(prepararSolicitud(CAJA_SAN_JUAN, {}, LLAVE_ONE, ahora).headers.Authorization);
        expect(opciones.headers.Authorization).not.toBe(prepararSolicitud(CAJA_SAN_JUAN, {}, LLAVE, ahora).headers.Authorization);

        // Sin llave Kushki One se sigue usando la de la empresa, como antes
        await prisma.comercioKushkiOne.update({ where: { userId: e.id }, data: { kushkiOneCodeCif: null } });
        await infoTerminal(CAJA_SAN_JUAN);
        const otra = http.post.mock.calls[1][2] as { headers: Record<string, string> };
        expect(otra.headers.Authorization).toBe(prepararSolicitud(CAJA_SAN_JUAN, {}, LLAVE, ahora).headers.Authorization);
      } finally {
        reloj.mockRestore();
      }
    });
  });

  describe('POST /api/datafonos/admin/empresas/:id/identificar-datafonos', () => {
    const llamar = (id: string, token: string, cuerpo: object = {}) =>
      request(app).post(`/api/datafonos/admin/empresas/${id}/identificar-datafonos`).set('Authorization', `Bearer ${token}`).send(cuerpo);

    it('el administrador lo corre para una empresa (o desde una de sus tiendas) y recibe el resumen', async () => {
      const { e, pioneros, b } = await escenario();
      porSerial({ [CAJA_PIONEROS]: [{ ticket_number: b.ticket_number }] });
      const token = tokenPara(await crearUsuarioDePrueba({ rol: 'admin' }));
      const res = await llamar(pioneros.id, token, { dias: 7 });
      expect(res.status).toBe(200);
      expect(res.body.resumen).toMatchObject({ pendientes: 3, identificadas: 1 });
      expect((await movimientoDe(b.ticket_number)).tx.sedeId).toBe(pioneros.id);
      expect((await llamar(e.id, token, { dias: 0 })).status).toBe(400);
      expect((await llamar('00000000-0000-0000-0000-000000000000', token)).status).toBe(404);
    });

    it('nadie más que el administrador puede correrlo', async () => {
      const { e } = await escenario();
      const res = await llamar(e.id, tokenPara(e));
      expect(res.status).toBe(403);
    });
  });
});
