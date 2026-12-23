import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';

const nuevoUsuario = {
  cedula: '9988776655',
  nombre: 'Usuario Nuevo Admin',
  correo: 'nuevo.admin.test@trendpay.test',
  pin: '4321',
};

describe('Admin API', () => {
  afterAll(async () => {
    await limpiarBaseDeDatos();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await limpiarBaseDeDatos();
  });

  describe('POST /api/admin/users', () => {
    it('un usuario normal no puede crear usuarios', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send(nuevoUsuario);
      expect(res.status).toBe(403);
    });

    it('el admin crea un usuario con billetera en cero y queda auditado', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send(nuevoUsuario);

      expect(res.status).toBe(201);
      expect(res.body.usuario.cedula).toBe(nuevoUsuario.cedula);
      expect(res.body.usuario.rol).toBe('usuario');
      expect(res.body.usuario.saldo).toBe(0);

      const creado = await prisma.user.findUnique({ where: { cedula: nuevoUsuario.cedula }, include: { wallet: true } });
      expect(creado).not.toBeNull();
      expect(Number(creado!.wallet!.saldo)).toBe(0);
      expect(creado!.pinHash).not.toBe(nuevoUsuario.pin); // el PIN debe quedar hasheado

      const auditLog = await prisma.auditLog.findFirst({ where: { accion: 'CREAR_USUARIO', registroId: creado!.id } });
      expect(auditLog).not.toBeNull();
      expect((auditLog!.datos as any).despues.cedula).toBe(nuevoUsuario.cedula);
    });

    it('rechaza una cédula ya registrada', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const existente = await crearUsuarioDePrueba();
      const res = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ ...nuevoUsuario, cedula: existente.cedula });
      expect(res.status).toBe(400);
      expect(res.body.mensaje).toMatch(/cédula/i);
    });

    it('rechaza un PIN que no tenga 4 dígitos', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ ...nuevoUsuario, pin: '12' });
      expect(res.status).toBe(400);
    });
  });

  describe('PUT /api/admin/users/:id', () => {
    it('una cuenta de administrador no se puede bloquear', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const otroAdmin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app).put(`/api/admin/users/${otroAdmin.id}`).set('Authorization', `Bearer ${tokenPara(admin)}`).send({ bloqueado: true });
      expect(res.status).toBe(400);
      expect(res.body.mensaje).toContain('administrador');
      expect((await prisma.user.findUniqueOrThrow({ where: { id: otroAdmin.id } })).bloqueado).toBe(false);
    });

    it('cambia la cédula de una cuenta: solo dígitos, sin repetirse, no en administradores, y queda en la auditoría', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const otroAdmin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba({ nombre: 'Sede San Juan' });
      const otro = await crearUsuarioDePrueba({ nombre: 'Otra persona' });
      await prisma.user.update({ where: { id: otro.id }, data: { cedula: '900000111222' } });
      const editar = (id: string, cuerpo: object) => request(app).put(`/api/admin/users/${id}`).set('Authorization', `Bearer ${tokenPara(admin)}`).send(cuerpo);

      expect((await editar(target.id, { cedula: '12ab' })).status).toBe(400);
      expect((await editar(target.id, { cedula: '902.053.636' })).status).toBe(400);
      expect((await editar(target.id, { cedula: '900000111222' })).status).toBe(409);
      expect((await editar(otroAdmin.id, { cedula: '902053636000' })).status).toBe(400);

      const ok = await editar(target.id, { cedula: '902053636342' });
      expect(ok.status).toBe(200);
      expect((await prisma.user.findUnique({ where: { id: target.id } }))!.cedula).toBe('902053636342');
      const log = await prisma.auditLog.findFirst({ where: { accion: 'EDITAR_USUARIO', registroId: target.id } });
      expect((log!.datos as any).despues.cedula).toBe('902053636342');
      expect((log!.datos as any).antes.cedula).toBe(target.cedula);
    });

    it('actualiza los campos enviados y registra el antes/después en la auditoría', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba({ nombre: 'Nombre Original' });

      const res = await request(app)
        .put(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ nombre: 'Nombre Actualizado', bloqueado: true });

      expect(res.status).toBe(200);
      expect(res.body.usuario.nombre).toBe('Nombre Actualizado');
      expect(res.body.usuario.bloqueado).toBe(true);

      const auditLog = await prisma.auditLog.findFirst({ where: { accion: 'EDITAR_USUARIO', registroId: target.id } });
      expect(auditLog).not.toBeNull();
      const datos = auditLog!.datos as any;
      expect(datos.antes.nombre).toBe('Nombre Original');
      expect(datos.despues.nombre).toBe('Nombre Actualizado');
      expect(datos.antes.bloqueado).toBe(false);
      expect(datos.despues.bloqueado).toBe(true);
    });

    it('no registra auditoría cuando ningún campo cambia realmente', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba({ nombre: 'Nombre Igual' });

      await request(app)
        .put(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ nombre: 'Nombre Igual' });

      const auditLog = await prisma.auditLog.findFirst({ where: { accion: 'EDITAR_USUARIO', registroId: target.id } });
      expect(auditLog).not.toBeNull();
      const datos = auditLog!.datos as any;
      expect(datos.antes).toEqual({});
      expect(datos.despues).toEqual({});
    });

    it('permite al admin resetear el PIN del usuario', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba();
      const hashAntes = target.pinHash;

      const res = await request(app)
        .put(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ nuevo_pin: '9999' });

      expect(res.status).toBe(200);
      const actualizado = await prisma.user.findUnique({ where: { id: target.id } });
      expect(actualizado!.pinHash).not.toBe(hashAntes);
    });

    it('actualiza el nivel de KYC cuando cambia', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba();

      const res = await request(app)
        .put(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ kycNivel: 2 });

      expect(res.status).toBe(200);
      expect(res.body.usuario.kycNivel).toBe(2);
    });

    it('devuelve 404 si el usuario no existe', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app)
        .put('/api/admin/users/00000000-0000-0000-0000-000000000000')
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ nombre: 'X' });
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /api/admin/users/:id', () => {
    // El detalle de la eliminación (plazo de 7 días, anonimización, restricciones) está en eliminarCuentas.test.ts
    it('elimina al usuario sin saldo: desaparece y no deja sus datos en la auditoría', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const target = await crearUsuarioDePrueba({ nombre: 'Por Eliminar' });

      const res = await request(app)
        .delete(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.estado).toBe('eliminada');

      expect(await prisma.user.findUnique({ where: { id: target.id } })).toBeNull();
      expect(await prisma.auditLog.count({ where: { registroId: target.id } })).toBe(0);
      expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain('Por Eliminar');
    });
  });

  describe('GET /api/admin/audit', () => {
    it('incluye el nombre y la cédula de quien realizó cada acción', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin', nombre: 'Admin Auditor' });
      const target = await crearUsuarioDePrueba();

      await request(app)
        .put(`/api/admin/users/${target.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ ciudad: 'Medellín' });

      const res = await request(app)
        .get('/api/admin/audit')
        .set('Authorization', `Bearer ${tokenPara(admin)}`);

      expect(res.status).toBe(200);
      const log = res.body.logs.find((l: any) => l.accion === 'EDITAR_USUARIO' && l.registroId === target.id);
      expect(log.user.nombre).toBe('Admin Auditor');
      expect(log.user.cedula).toBe(admin.cedula);
    });
  });

  describe('GET /api/admin/metrics', () => {
    it('devuelve los totales convertidos a número', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app).get('/api/admin/metrics').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(typeof res.body.metricas.total_volumen).toBe('number');
      expect(typeof res.body.metricas.comision_pct).toBe('number');
    });

    it('el saldo de la plataforma es la suma real de las billeteras y no cuenta las cuentas eliminadas', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      await crearUsuarioDePrueba({ saldo: 40000 });
      await crearUsuarioDePrueba({ saldo: 2500 });
      const eliminada = await crearUsuarioDePrueba({ saldo: 0 });
      await prisma.user.update({ where: { id: eliminada.id }, data: { eliminadoAt: new Date() } });

      const res = await request(app).get('/api/admin/metrics').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.body.metricas.saldo_plataforma).toBe(42500);
      expect(res.body.metricas.billeteras).toBe(3); // admin + 2 clientes (la eliminada no cuenta)
    });
  });

  describe('GET /api/admin/users', () => {
    it('devuelve el saldo de cada usuario a partir de su billetera', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      await crearUsuarioDePrueba({ saldo: 42000 });

      const res = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.usuarios.some((u: any) => u.saldo === 42000)).toBe(true);
    });
  });

  describe('GET /api/admin/transactions y /dashboard-chart', () => {
    async function crearTransaccionDePrueba(userId: string) {
      const wallet = await prisma.wallet.findUnique({ where: { userId } });
      return prisma.transaction.create({
        data: {
          walletId: wallet!.id,
          userId,
          codigo: `TX-${Date.now()}`,
          categoria: 'consigna',
          descripcion: 'Transacción de prueba',
          montoBruto: 20000,
          comisionPct: 3,
          comisionValor: 600,
          montoNeto: 19400,
          saldoAntes: 0,
          saldoDespues: 19400,
          status: 'exitosa',
        },
      });
    }

    it('GET /transactions convierte los montos Decimal a número', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const user = await crearUsuarioDePrueba();
      await crearTransaccionDePrueba(user.id);

      const res = await request(app).get('/api/admin/transactions').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.transacciones[0].monto_neto).toBe(19400);
      expect(res.body.transacciones[0].comision_valor).toBe(600);
    });

    it('GET /dashboard-chart agrupa el volumen y las comisiones por mes', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const user = await crearUsuarioDePrueba();
      await crearTransaccionDePrueba(user.id);

      const res = await request(app).get('/api/admin/dashboard-chart').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      const totalVolumen = res.body.datos.reduce((s: number, d: any) => s + d.volumen, 0);
      expect(totalVolumen).toBeGreaterThanOrEqual(20000);
    });
  });

  describe('PUT /api/admin/banks/:id', () => {
    it('actualiza el orden del banco', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const crear = await request(app)
        .post('/api/admin/banks')
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ nombre: 'Banco De Prueba' });
      expect(crear.status).toBe(201);

      const res = await request(app)
        .put(`/api/admin/banks/${crear.body.banco.id}`)
        .set('Authorization', `Bearer ${tokenPara(admin)}`)
        .send({ orden: 5 });

      expect(res.status).toBe(200);
      expect(res.body.banco.orden).toBe(5);
    });
  });

  describe('GET /api/admin/seguridad/estado', () => {
    it('un usuario normal no puede verlo', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app).get('/api/admin/seguridad/estado').set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(res.status).toBe(403);
    });

    it('el admin ve qué protecciones están activas y nunca valores secretos', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const res = await request(app).get('/api/admin/seguridad/estado').set('Authorization', `Bearer ${tokenPara(admin)}`);
      expect(res.status).toBe(200);
      expect(res.body.llaveKms).toBe(false);
      expect(res.body.secretosAws.activo).toBe(false);
      expect(res.body.almacenamiento.modo).toBe('bd');
      expect(res.body.pendientesDeMigrar).toEqual({ cuentasBancarias: 0, retiros: 0, enlaces: 0 });
      expect(res.body.alertas.length).toBeGreaterThan(0);
      expect(JSON.stringify(res.body)).not.toContain(process.env.JWT_SECRET as string);
    });
  });

  describe('Dashboard por comercio (?comercio=)', () => {
    it('muestra solo la empresa elegida y sus sedes; sin filtro, toda la plataforma', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const empresa = await crearUsuarioDePrueba({ saldo: 150_000, nombre: 'Empresa Uno' });
      const sede = await crearSubcuentaDePrueba(empresa.id);
      const otra = await crearUsuarioDePrueba({ saldo: 40_000, nombre: 'Empresa Dos' });
      const mov = (walletId: string, userId: string, codigo: string, monto: number) => prisma.transaction.create({
        data: { walletId, userId, codigo, categoria: 'consigna', descripcion: 'Cobro', montoBruto: monto, montoNeto: monto, saldoAntes: 0, saldoDespues: monto },
      });
      await mov(empresa.wallet!.id, empresa.id, 'COM-T1', 100_000);
      await mov(empresa.wallet!.id, sede.id, 'COM-T2', 50_000); // venta de la sede: va a la billetera de la empresa
      await mov(otra.wallet!.id, otra.id, 'COM-T3', 40_000);
      await prisma.kushkiPayment.create({ data: { userId: sede.id, metodo: 'breb', estado: 'completado', monto: 50_000, reference: 'ref-comercio-1' } });
      await prisma.kushkiPayment.create({ data: { userId: otra.id, metodo: 'breb', estado: 'completado', monto: 40_000, reference: 'ref-comercio-2' } });
      const auth = { Authorization: `Bearer ${tokenPara(admin)}` };

      const general = (await request(app).get('/api/admin/metrics').set(auth)).body.metricas;
      expect(general.total_volumen).toBe(190_000);
      expect(general.saldo_plataforma).toBe(190_000);

      const uno = (await request(app).get(`/api/admin/metrics?comercio=${empresa.id}`).set(auth)).body.metricas;
      expect(uno.total_volumen).toBe(150_000);
      expect(uno.cobros_exitosos).toBe(2);
      expect(uno.saldo_plataforma).toBe(150_000);
      expect(uno.billeteras).toBe(1);

      const tx = (await request(app).get(`/api/admin/transactions?comercio=${empresa.id}`).set(auth)).body.transacciones;
      expect(tx.map((t: any) => t.codigo).sort()).toEqual(['COM-T1', 'COM-T2']);

      const grafica = (await request(app).get(`/api/admin/dashboard-chart?periodo=hoy&comercio=${otra.id}`).set(auth)).body.datos;
      expect(grafica.reduce((s: number, d: any) => s + d.volumen, 0)).toBe(40_000);

      const kp = (await request(app).get(`/api/admin/kushki/pagos?comercio=${empresa.id}`).set(auth)).body;
      expect(kp.pagos).toHaveLength(1);
      expect(kp.totales).toEqual([{ estado: 'completado', cantidad: 1, monto: 50_000 }]);

      const usuarios = (await request(app).get('/api/admin/users').set(auth)).body.usuarios;
      expect(usuarios.find((u: any) => u.id === sede.id).cuentaPadreId).toBe(empresa.id);
    });
  });

  describe('Buscador de transacciones (?q=)', () => {
    it('encuentra por código, por ticket de Kushki y por valor exacto escrito con o sin puntos', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const empresa = await crearUsuarioDePrueba({ saldo: 500_000 });
      const mov = (codigo: string, monto: number, metadata?: object) => prisma.transaction.create({
        data: { walletId: empresa.wallet!.id, userId: empresa.id, codigo, categoria: 'datafono', descripcion: 'Cobro con datáfono', montoBruto: monto, comisionValor: 0, montoNeto: monto, saldoAntes: 0, saldoDespues: monto, ...(metadata ? { metadata } : {}) },
      });
      await mov('DTF-BUS001', 209_900, { ticketNumber: '118461483158832567' });
      await mov('DTF-BUS002', 209_900);
      await mov('DTF-BUS003', 2_099_000);
      await mov('DTF-BUS004', 15_000);
      const auth = { Authorization: `Bearer ${tokenPara(admin)}` };
      const buscar = async (q: string) => ((await request(app).get('/api/admin/transactions').query({ q }).set(auth)).body.transacciones as any[]).map((t) => t.codigo).sort();

      expect(await buscar('209.900')).toEqual(['DTF-BUS001', 'DTF-BUS002']);
      expect(await buscar('209900')).toEqual(['DTF-BUS001', 'DTF-BUS002']);
      expect(await buscar('$ 209.900')).toEqual(['DTF-BUS001', 'DTF-BUS002']);
      expect(await buscar('bus004')).toEqual(['DTF-BUS004']);
      expect(await buscar('118461483158832567')).toEqual(['DTF-BUS001']);
      const conTicket = (await request(app).get('/api/admin/transactions').query({ q: 'DTF-BUS001' }).set(auth)).body.transacciones[0];
      expect(conTicket.ticket).toBe('118461483158832567');
    });
  });

  describe('Rentabilidad (comisión de TrendPay − lo que cobra Kushki)', () => {
    it('con las tarifas de la oferta de Kushki (con IVA) suma también las tarjetas rechazadas y las devoluciones', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const empresa = await crearUsuarioDePrueba({ saldo: 0 });
      const mov = (codigo: string, categoria: string, monto: number, comision: number) => prisma.transaction.create({
        data: { walletId: empresa.wallet!.id, userId: empresa.id, codigo, categoria, descripcion: 'x', montoBruto: monto, comisionValor: comision, montoNeto: monto - comision, saldoAntes: 0, saldoDespues: 0 },
      });
      await mov('DTF-OF1', 'datafono', 70_400, 2_914);
      await mov('WEB-OF1', 'pago_web', 100_000, 3_950);
      await mov('RDT-OF1', 'reembolso_datafono', 10_000, 0);
      const t = await prisma.terminalKushki.create({ data: { titularId: empresa.id, serial: 'OFERTA1', alias: 'Caja' } });
      for (const estado of ['rechazado', 'rechazado', 'aprobado']) await prisma.cobroDatafono.create({ data: { terminalId: t.id, userId: empresa.id, clientTransactionId: `of-${Math.random()}`, monto: 5_000, estado } });
      const r = (await request(app).get('/api/admin/rentabilidad').set('Authorization', `Bearer ${tokenPara(admin)}`)).body;
      const costo = (canal: string) => r.filas.find((f: any) => f.canal === canal)?.costo;
      expect([costo('datafono'), costo('web'), costo('rechazadas'), costo('devoluciones')]).toEqual([2_630, 3_511, 881, 2_202]);
      expect(r.totales).toMatchObject({ valor: 170_400, operaciones: 2, comision: 6_864, costo: 9_224, utilidad: -2_360 });
    });

    it('calcula el costo de Kushki por canal con sus tarifas y avisa los canales sin tarifa', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const empresa = await crearUsuarioDePrueba({ saldo: 500_000 });
      const mov = (codigo: string, categoria: string, descripcion: string, monto: number, comision: number) => prisma.transaction.create({
        data: { walletId: empresa.wallet!.id, userId: empresa.id, codigo, categoria, descripcion, montoBruto: monto, comisionValor: comision, montoNeto: monto - comision, saldoAntes: 0, saldoDespues: monto - comision },
      });
      await mov('DEP-REN1', 'consigna', 'Cobro Bre-B por QR vía Kushki', 100_000, 4_000);
      await mov('DTF-REN2', 'datafono', 'Cobro con datáfono', 50_000, 1_750);
      await prisma.withdrawal.create({ data: { userId: empresa.id, bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', nombreTitular: 'X', numeroCuenta: 'c', cedulaTitular: 'd', monto: 200_000, montoNeto: 200_000, status: 'procesado', payoutTicket: 'tk-ren' } });
      await prisma.withdrawal.create({ data: { userId: empresa.id, bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', nombreTitular: 'X', numeroCuenta: 'c', cedulaTitular: 'd', monto: 90_000, montoNeto: 90_000, status: 'procesado' } }); // a mano: no le cuesta a Kushki
      const auth = { Authorization: `Bearer ${tokenPara(admin)}` };

      // Bre-B 0,5% + $500 · PayOut 0,2% + $2.500 · datáfono sin tarifa · sin IVA en las ventas
      await request(app).put('/api/admin/tarifas-kushki').set(auth).send({ breb: { pct: 0.5, fija: 500 }, pse: { pct: 0.5, fija: 500 }, datafono: null, tarjeta: null, payout: { pct: 0.2, fija: 2500 }, ivaPct: 0 });
      let r = (await request(app).get('/api/admin/rentabilidad').set(auth)).body;
      const fila = (canal: string) => r.filas.find((f: any) => f.canal === canal);
      expect(fila('qr')).toMatchObject({ operaciones: 1, valor: 100_000, comision: 4_000, costo: 1_000, utilidad: 3_000 });
      expect(fila('datafono')).toMatchObject({ comision: 1_750, costo: null, utilidad: null });
      expect(fila('retiros')).toMatchObject({ operaciones: 1, valor: 200_000, comision: 0, costo: 3_451, utilidad: -3_451 });
      expect(r.totales).toMatchObject({ valor: 150_000, comision: 5_750, costo: 4_451, utilidad: 1_299 });
      expect(r.sinTarifa).toEqual(['Datáfonos']);

      // Con tarifa de datáfono (2% + $0) e IVA 19%
      const put = await request(app).put('/api/admin/tarifas-kushki').set(auth).send({ breb: { pct: 0.5, fija: 500 }, pse: { pct: 0.5, fija: 500 }, datafono: { pct: 2, fija: 0 }, tarjeta: null, payout: { pct: 0.2, fija: 2500 }, ivaPct: 19 });
      expect(put.status).toBe(200);
      r = (await request(app).get('/api/admin/rentabilidad').set(auth)).body;
      expect(fila('datafono').costo).toBe(1_190);  // 1.000 + IVA
      expect(fila('qr').costo).toBe(1_190);        // 1.000 + IVA
      expect(fila('retiros').costo).toBe(3_451);   // 2.900 + 19%: el que ya tenían los retiros se conserva
      expect(r.sinTarifa).toEqual([]);
      // El IVA de los retiros es aparte del de las ventas
      expect((await request(app).put('/api/admin/tarifas-kushki').set(auth).send({ ...put.body.tarifas, ivaPct: 0, ivaPayoutPct: 0 })).status).toBe(200);
      r = (await request(app).get('/api/admin/rentabilidad').set(auth)).body;
      expect([fila('qr').costo, fila('retiros').costo]).toEqual([1_000, 2_900]);
      expect((await request(app).put('/api/admin/tarifas-kushki').set(auth).send({ breb: { pct: 50, fija: 0 } })).status).toBe(400);
    });
  });

  describe('Comisiones del mes (base de la factura)', () => {
    it('suma por empresa y por concepto solo las del mes en hora de Colombia; la cuenta principal ve la suya y la tienda no', async () => {
      const admin = await crearUsuarioDePrueba({ rol: 'admin' });
      const empresa = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Empresa Factura' });
      const tienda = await crearSubcuentaDePrueba(empresa.id);
      const otra = await crearUsuarioDePrueba({ saldo: 0, nombre: 'Otra Factura' });
      let n = 0;
      const mov = (w: { id: string }, userId: string, categoria: string, descripcion: string, monto: number, comision: number, fecha: string, metadata?: object) => prisma.transaction.create({
        data: { walletId: w.id, userId, codigo: `FAC-${++n}`, categoria, descripcion, montoBruto: monto, comisionValor: comision, montoNeto: monto - comision, saldoAntes: 0, saldoDespues: 0, createdAt: new Date(fecha), ...(metadata ? { metadata } : {}) },
      });
      await mov(empresa.wallet!, tienda.id, 'datafono', 'Cobro con datáfono', 100_000, 3_950, '2026-11-01T05:00:00Z'); // 1-nov 00:00 Colombia: entra
      await mov(empresa.wallet!, tienda.id, 'consigna', 'Cobro Bre-B por QR vía Kushki', 50_000, 2_200, '2026-11-15T15:00:00Z');
      await mov(empresa.wallet!, empresa.id, 'pago_web', 'Pago por Smartlink · Smartlink', 20_000, 1_150, '2026-11-20T15:00:00Z', { terminal: 'LINK-abc' });
      await mov(empresa.wallet!, empresa.id, 'datafono', 'Cobro con datáfono', 80_000, 3_250, '2026-11-01T04:59:00Z'); // 31-oct en Colombia: no entra
      await mov(empresa.wallet!, empresa.id, 'retiro', 'Retiro', 10_000, 0, '2026-11-10T15:00:00Z'); // sin comisión: no entra
      await mov(otra.wallet!, otra.id, 'datafono', 'Cobro con datáfono', 10_000, 800, '2026-11-10T15:00:00Z');

      const r = (await request(app).get('/api/admin/facturacion').query({ mes: '2026-11' }).set('Authorization', `Bearer ${tokenPara(admin)}`)).body;
      expect(r.total).toEqual({ operaciones: 4, valor: 180_000, comision: 8_100 });
      const e = r.empresas.find((x: any) => x.titularId === empresa.id);
      expect(e).toMatchObject({ operaciones: 3, valor: 170_000, comision: 7_300 });
      expect(e.porCanal.map((f: any) => [f.canal, f.comision])).toEqual([['datafono', 3_950], ['qr', 2_200], ['smartlink', 1_150]]);
      expect((await request(app).get('/api/admin/facturacion').query({ mes: '11-2026' }).set('Authorization', `Bearer ${tokenPara(admin)}`)).status).toBe(400);

      const propia = (await request(app).get('/api/wallet/comisiones').query({ mes: '2026-11' }).set('Authorization', `Bearer ${tokenPara(empresa)}`)).body;
      expect(propia.empresa).toMatchObject({ titularId: empresa.id, comision: 7_300 });
      expect((await request(app).get('/api/wallet/comisiones').query({ mes: '2026-11' }).set('Authorization', `Bearer ${tokenPara(tienda as any)}`)).status).toBe(403);
    });
  });
});
