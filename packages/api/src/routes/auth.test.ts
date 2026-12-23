import request from 'supertest';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, tokenPara } from '../tests/testUtils';

jest.mock('../utils/email', () => {
  const actual = jest.requireActual('../utils/email');
  return { ...actual, sendOtpEmail: jest.fn() };
});
import { sendOtpEmail } from '../utils/email';

describe('Auth API', () => {
  afterAll(async () => {
    await limpiarBaseDeDatos();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await limpiarBaseDeDatos();
    jest.clearAllMocks();
    (sendOtpEmail as jest.Mock).mockResolvedValue(false);
  });

  describe('POST /api/auth/register', () => {
    it('crea la cuenta con billetera en cero y devuelve tokens', async () => {
      const res = await request(app).post('/api/auth/register').send({
        cedula: '5551112233',
        nombre: 'Nuevo Usuario Registro',
        correo: 'registro.test@trendpay.test',
        pin: '1357',
      });

      expect(res.status).toBe(201);
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.usuario.saldo).toBe(0);

      const creado = await prisma.user.findUnique({ where: { cedula: '5551112233' } });
      expect(creado).not.toBeNull();
      expect(creado!.pinHash).not.toBe('1357');
    });
  });

  describe('POST /api/auth/login', () => {
    it('inicia sesión con cédula y PIN correctos', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 15000 }); // PIN de prueba: 1234

      const res = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });

      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.usuario.saldo).toBe(15000);
      expect(res.body.usuario.cedula).toBe(user.cedula);
    });

    it('rechaza un PIN incorrecto', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '0000' });
      expect(res.status).toBe(401);
    });

    it('pide verificación en dos pasos y completa el login con el código correcto', async () => {
      const user = await crearUsuarioDePrueba();
      await prisma.user.update({ where: { id: user.id }, data: { requiere2fa: true } });

      const login = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      expect(login.status).toBe(200);
      expect(login.body.requiere2fa).toBe(true);
      expect(login.body.otp_debug).toBeDefined();

      const verify = await request(app)
        .post('/api/auth/login/verify-2fa')
        .send({ cedula: user.cedula, otp: login.body.otp_debug });

      expect(verify.status).toBe(200);
      expect(verify.body.accessToken).toBeDefined();
    });

    it('rechaza cuando faltan cédula o PIN', async () => {
      const res = await request(app).post('/api/auth/login').send({ cedula: '1023456789' });
      expect(res.status).toBe(400);
    });

    it('rechaza una cédula que no existe', async () => {
      const res = await request(app).post('/api/auth/login').send({ cedula: '9999999999', pin: '1234' });
      expect(res.status).toBe(401);
    });

    it('bloquea la cuenta por 30 minutos tras 5 intentos fallidos de PIN', async () => {
      const user = await crearUsuarioDePrueba();

      let ultimaRespuesta;
      for (let i = 0; i < 5; i++) {
        ultimaRespuesta = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '0000' });
      }
      expect(ultimaRespuesta!.status).toBe(401);
      expect(ultimaRespuesta!.body.mensaje).toMatch(/bloqueada por 30 minutos/);

      const bloqueado = await prisma.user.findUnique({ where: { id: user.id } });
      expect(bloqueado!.bloqueado).toBe(true);

      const intentoConPinCorrecto = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      expect(intentoConPinCorrecto.status).toBe(423);
    });

    it('devuelve 500 si requiere 2FA pero la cuenta no tiene correo configurado', async () => {
      const user = await crearUsuarioDePrueba();
      await prisma.user.update({ where: { id: user.id }, data: { requiere2fa: true, correo: '' } });

      const res = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      expect(res.status).toBe(500);
    });

    it('devuelve 500 si falla el envío del código 2FA por correo', async () => {
      const user = await crearUsuarioDePrueba();
      await prisma.user.update({ where: { id: user.id }, data: { requiere2fa: true } });
      (sendOtpEmail as jest.Mock).mockRejectedValueOnce(new Error('SMTP caído'));

      const res = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      expect(res.status).toBe(500);
    });
  });

  describe('POST /api/auth/refresh', () => {
    it('rechaza cuando no se envía refresh token', async () => {
      const res = await request(app).post('/api/auth/refresh').send({});
      expect(res.status).toBe(401);
    });

    it('rechaza un refresh token con formato inválido', async () => {
      const res = await request(app).post('/api/auth/refresh').send({ refreshToken: 'no-es-un-jwt' });
      expect(res.status).toBe(401);
    });

    it('rechaza un refresh token válido pero sin sesión activa', async () => {
      const user = await crearUsuarioDePrueba();
      const login = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      await prisma.session.updateMany({ where: { userId: user.id }, data: { revokedAt: new Date() } });

      const res = await request(app).post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken });
      expect(res.status).toBe(401);
    });

    it('rota el refresh token y emite un nuevo access token', async () => {
      const user = await crearUsuarioDePrueba();
      const login = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });

      const res = await request(app).post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken });
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).not.toBe(login.body.refreshToken);

      const sesionVieja = await prisma.session.findFirst({ where: { refreshToken: login.body.refreshToken } });
      expect(sesionVieja!.revokedAt).not.toBeNull();
    });
  });

  describe('DELETE /api/auth/sessions/:id', () => {
    it('cierra una sesión propia', async () => {
      const user = await crearUsuarioDePrueba();
      const login = await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' });
      const sesion = await prisma.session.findFirst({ where: { userId: user.id } });

      const res = await request(app)
        .delete(`/api/auth/sessions/${sesion!.id}`)
        .set('Authorization', `Bearer ${tokenPara(user)}`);

      expect(res.status).toBe(200);
      const actualizada = await prisma.session.findUnique({ where: { id: sesion!.id } });
      expect(actualizada!.revokedAt).not.toBeNull();
    });

    it('rechaza cerrar la sesión de otro usuario', async () => {
      const user = await crearUsuarioDePrueba();
      const otro = await crearUsuarioDePrueba();
      await request(app).post('/api/auth/login').send({ cedula: otro.cedula, pin: '1234' });
      const sesionDeOtro = await prisma.session.findFirst({ where: { userId: otro.id } });

      const res = await request(app)
        .delete(`/api/auth/sessions/${sesionDeOtro!.id}`)
        .set('Authorization', `Bearer ${tokenPara(user)}`);

      expect(res.status).toBe(404);
    });

    it('devuelve 404 si la sesión no existe', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app)
        .delete('/api/auth/sessions/no-existe')
        .set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(res.status).toBe(404);
    });
  });

  describe('sesión actual (cabecera X-Sesion-Actual)', () => {
    async function conDosSesiones() {
      const user = await crearUsuarioDePrueba();
      const entrar = async () => (await request(app).post('/api/auth/login').send({ cedula: user.cedula, pin: '1234' })).body.refreshToken as string;
      const mia = await entrar();
      const otra = await entrar();
      const abierta = async (t: string) => (await prisma.session.findFirstOrThrow({ where: { refreshToken: t } })).revokedAt === null;
      return { mia, otra, abierta, auth: { Authorization: `Bearer ${tokenPara(user)}` } };
    }

    it('la lista marca cuál es, y «Cerrar las demás» la conserva', async () => {
      const { mia, otra, abierta, auth } = await conDosSesiones();
      const lista = await request(app).get('/api/auth/sessions').set(auth).set('X-Sesion-Actual', mia);
      expect(lista.body.sesiones.map((s: any) => s.actual).sort()).toEqual([false, true]);
      expect((await request(app).post('/api/auth/sessions/revoke-others').set(auth).set('X-Sesion-Actual', mia)).status).toBe(200);
      expect(await abierta(mia)).toBe(true);
      expect(await abierta(otra)).toBe(false);
    });

    it('si no se reconoce la sesión actual no se cierra ninguna', async () => {
      const { mia, otra, abierta, auth } = await conDosSesiones();
      expect((await request(app).post('/api/auth/sessions/revoke-others').set(auth)).status).toBe(400);
      expect((await request(app).post('/api/auth/sessions/revoke-others').set(auth).set('X-Sesion-Actual', 'inventado')).status).toBe(400);
      expect(await abierta(mia)).toBe(true);
      expect(await abierta(otra)).toBe(true);
    });

    it('cerrar sesión la cierra en el servidor, sin tocar las demás', async () => {
      const { mia, otra, abierta, auth } = await conDosSesiones();
      await request(app).post('/api/auth/logout').set(auth).set('X-Sesion-Actual', mia);
      expect(await abierta(mia)).toBe(false);
      expect(await abierta(otra)).toBe(true);
    });

    it('el navegador puede mandar la cabecera (CORS)', async () => {
      const r = await request(app).options('/api/auth/sessions').set('Origin', 'http://localhost:3000').set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'x-sesion-actual');
      expect(String(r.headers['access-control-allow-headers']).toLowerCase()).toContain('x-sesion-actual');
    });
  });

  describe('POST /api/auth/validate-email', () => {
    it('rechaza cuando no se envía correo', async () => {
      const res = await request(app).post('/api/auth/validate-email').send({});
      expect(res.status).toBe(400);
    });

    it('rechaza un formato de correo inválido', async () => {
      const res = await request(app).post('/api/auth/validate-email').send({ correo: 'no-es-un-correo' });
      expect(res.body.ok).toBe(false);
    });

    it('rechaza dominios desechables', async () => {
      const res = await request(app).post('/api/auth/validate-email').send({ correo: 'test@mailinator.com' });
      expect(res.body.ok).toBe(false);
      expect(res.body.mensaje).toMatch(/desechables/);
    });

    it('rechaza un correo ya registrado', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app).post('/api/auth/validate-email').send({ correo: user.correo });
      expect(res.body.ok).toBe(false);
      expect(res.body.mensaje).toMatch(/ya está registrado/);
    });

    it('acepta un correo válido y disponible', async () => {
      const res = await request(app).post('/api/auth/validate-email').send({ correo: 'nuevo.correo@ejemplo.com' });
      expect(res.body.ok).toBe(true);
    });
  });

  describe('GET /api/auth/me', () => {
    it('devuelve el usuario autenticado con su saldo', async () => {
      const user = await crearUsuarioDePrueba({ saldo: 7000 });
      const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenPara(user)}`);
      expect(res.status).toBe(200);
      expect(res.body.usuario.saldo).toBe(7000);
    });
  });

  describe('PUT /api/auth/change-pin', () => {
    it('cambia el PIN cuando el actual es correcto', async () => {
      const user = await crearUsuarioDePrueba(); // PIN de prueba: 1234

      const res = await request(app)
        .put('/api/auth/change-pin')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ pin_actual: '1234', pin_nuevo: '5678', pin_confirmar: '5678' });

      expect(res.status).toBe(200);

      const actualizado = await prisma.user.findUnique({ where: { id: user.id } });
      expect(actualizado!.pinHash).not.toBe(user.pinHash);
    });

    it('rechaza el cambio si el PIN actual no coincide', async () => {
      const user = await crearUsuarioDePrueba();
      const res = await request(app)
        .put('/api/auth/change-pin')
        .set('Authorization', `Bearer ${tokenPara(user)}`)
        .send({ pin_actual: '0000', pin_nuevo: '5678', pin_confirmar: '5678' });
      expect(res.status).toBe(400);
    });
  });
});
