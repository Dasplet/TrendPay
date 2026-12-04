import request from 'supertest';
import { createHash, generateKeyPairSync, createSign, randomBytes } from 'node:crypto';
import { encodeCBOR } from '@levischuck/tiny-cbor';
import app, { prisma } from '../index';
import { limpiarBaseDeDatos, crearUsuarioDePrueba, crearSubcuentaDePrueba, tokenPara } from '../tests/testUtils';

const ORIGEN = 'http://localhost:3000';
const RP_ID = 'localhost';
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();

// Un "teléfono" simulado: guarda una llave y responde como lo haría el autenticador de huella o rostro
function crearTelefono() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const credId = randomBytes(32);
  let contador = 0;
  const llaveCose = Buffer.from(encodeCBOR(new Map<number, any>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])));
  const flags = (f: number) => Buffer.from([f]);
  const cuatro = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

  return {
    credId: b64u(credId),
    registrar(opts: any) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: opts.challenge, origin: ORIGEN, crossOrigin: false }));
      const lenId = Buffer.alloc(2); lenId.writeUInt16BE(credId.length);
      const authData = Buffer.concat([sha(RP_ID), flags(0x45), cuatro(0), Buffer.alloc(16), lenId, credId, llaveCose]);
      const attestationObject = Buffer.from(encodeCBOR(new Map<string, any>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])));
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal'] }, clientExtensionResults: {} };
    },
    firmar(opts: any, { uv = true, origen = ORIGEN } = {}) {
      contador += 1;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: opts.challenge, origin: origen, crossOrigin: false }));
      const authData = Buffer.concat([sha(RP_ID), flags(uv ? 0x05 : 0x01), cuatro(contador)]);
      const firma = createSign('SHA256').update(Buffer.concat([authData, sha(clientDataJSON)])).sign(privateKey);
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(firma), userHandle: null }, clientExtensionResults: {} };
    },
  };
}

async function registrar(usuario: any, tel = crearTelefono()) {
  const auth = `Bearer ${tokenPara(usuario)}`;
  const op = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', auth).set('Origin', ORIGEN).send({});
  expect(op.status).toBe(200);
  const ver = await request(app).post('/api/auth/passkey/registro/verificar').set('Authorization', auth).set('Origin', ORIGEN)
    .send({ respuesta: tel.registrar(op.body.options), desafio: op.body.desafio, nombre: 'Mi celular' });
  return { tel, op, ver };
}

describe('Biometría (passkeys)', () => {
  afterAll(async () => { await limpiarBaseDeDatos(); await prisma.$disconnect(); });
  beforeEach(async () => { await limpiarBaseDeDatos(); });

  it('registra un dispositivo y luego entra sin cédula ni PIN', async () => {
    const u = await crearUsuarioDePrueba({ saldo: 5000 });
    const { tel, ver } = await registrar(u);
    expect(ver.status).toBe(200);
    expect(await prisma.passkeyCredencial.count({ where: { userId: u.id } })).toBe(1);

    const op = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    expect(op.status).toBe(200);
    expect(op.body.options.allowCredentials ?? []).toHaveLength(0); // sin cédula: la llave del teléfono dice quién es

    const login = await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta: tel.firmar(op.body.options), desafio: op.body.desafio });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toBeTruthy();
    expect(login.body.usuario.cedula).toBe(u.cedula);
    expect(login.body.usuario.saldo).toBe(5000);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(1);
  });

  it('entra aunque la cuenta tenga la verificación en dos pasos encendida (la huella ya verifica a la persona)', async () => {
    const u = await crearUsuarioDePrueba();
    await prisma.user.update({ where: { id: u.id }, data: { requiere2fa: true } });
    const { tel } = await registrar(u);
    const op = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    const login = await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta: tel.firmar(op.body.options), desafio: op.body.desafio });
    expect(login.status).toBe(200);
    expect(login.body.requiere2fa).toBeUndefined();
  });

  it('rechaza una firma sin verificación de la persona, otro origen, un desafío ajeno y una llave desconocida', async () => {
    const u = await crearUsuarioDePrueba();
    const { tel } = await registrar(u);
    const pedir = async () => (await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({})).body;
    const intentar = (o: any, respuesta: any, desafio = o.desafio) => request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta, desafio });

    const a = await pedir();
    expect((await intentar(a, tel.firmar(a.options, { uv: false }))).status).toBe(401);
    const b = await pedir();
    expect((await intentar(b, tel.firmar(b.options, { origen: 'https://sitio-falso.com' }))).status).toBe(401);
    const c = await pedir(); const d = await pedir();
    expect((await intentar(c, tel.firmar(c.options), d.desafio)).status).toBe(401); // firma de un desafío con el token de otro
    const e = await pedir();
    expect((await intentar(e, crearTelefono().firmar(e.options))).status).toBe(401); // llave que no está registrada
    expect((await request(app).post('/api/auth/passkey/login/verificar').set('Origin', 'https://sitio-falso.com').send({ respuesta: tel.firmar(e.options), desafio: e.desafio })).status).toBeGreaterThanOrEqual(400); // el CORS general ya corta los orígenes no permitidos
  });

  it('no sirve para repetir una firma vieja (el contador debe subir)', async () => {
    const u = await crearUsuarioDePrueba();
    const { tel } = await registrar(u);
    const op = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    const respuesta = tel.firmar(op.body.options);
    expect((await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta, desafio: op.body.desafio })).status).toBe(200);
    const otra = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    // misma firma (contador 1) con un desafío nuevo: el contador no avanzó y además el desafío no coincide
    expect((await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta, desafio: otra.body.desafio })).status).toBe(401);
  });

  it('las tiendas y el administrador no pueden registrar ni usar biometría', async () => {
    const padre = await crearUsuarioDePrueba();
    const tienda = await crearSubcuentaDePrueba(padre.id, {});
    const admin = await crearUsuarioDePrueba({ rol: 'admin' });
    const rTienda = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', `Bearer ${tokenPara(tienda)}`).set('Origin', ORIGEN).send({});
    const rAdmin = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', `Bearer ${tokenPara(admin)}`).set('Origin', ORIGEN).send({});
    expect(rTienda.status).toBe(403);
    expect(rAdmin.status).toBe(403);

    // una credencial de admin metida a la fuerza tampoco entra
    const tel = crearTelefono();
    const { ver } = await registrar(padre, tel);
    expect(ver.status).toBe(200);
    await prisma.user.update({ where: { id: padre.id }, data: { rol: 'admin' } });
    const op = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    expect((await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta: tel.firmar(op.body.options), desafio: op.body.desafio })).status).toBe(401);
  });

  it('una cuenta bloqueada no entra con biometría', async () => {
    const u = await crearUsuarioDePrueba();
    const { tel } = await registrar(u);
    await prisma.user.update({ where: { id: u.id }, data: { bloqueado: true, bloqueadoHasta: new Date(Date.now() + 10 * 60_000) } });
    const op = await request(app).post('/api/auth/passkey/login/opciones').set('Origin', ORIGEN).send({});
    const r = await request(app).post('/api/auth/passkey/login/verificar').set('Origin', ORIGEN).send({ respuesta: tel.firmar(op.body.options), desafio: op.body.desafio });
    expect(r.status).toBe(423);
  });

  it('lista y quita dispositivos solo propios; respeta el máximo y el origen', async () => {
    const u = await crearUsuarioDePrueba(); const otro = await crearUsuarioDePrueba();
    const { ver } = await registrar(u);
    const auth = `Bearer ${tokenPara(u)}`;

    const lista = await request(app).get('/api/auth/passkey').set('Authorization', auth);
    expect(lista.body.credenciales).toHaveLength(1);
    expect(lista.body.credenciales[0].nombre).toBe('Mi celular');

    const ajeno = await request(app).delete(`/api/auth/passkey/${ver.body.credencial.id}`).set('Authorization', `Bearer ${tokenPara(otro)}`);
    expect(ajeno.status).toBe(404);

    const sinOrigen = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', auth).send({});
    expect(sinOrigen.status).toBe(400);
    const origenFalso = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', auth).set('Origin', 'https://sitio-falso.com').send({});
    expect(origenFalso.status).toBeGreaterThanOrEqual(400);

    for (let i = 0; i < 4; i++) expect((await registrar(u)).ver.status).toBe(200);
    const lleno = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', auth).set('Origin', ORIGEN).send({});
    expect(lleno.status).toBe(400);

    const quitado = await request(app).delete(`/api/auth/passkey/${ver.body.credencial.id}`).set('Authorization', auth);
    expect(quitado.status).toBe(200);
    expect(await prisma.passkeyCredencial.count({ where: { userId: u.id } })).toBe(4);
  });

  it('el registro exige un desafío válido emitido para ese usuario', async () => {
    const u = await crearUsuarioDePrueba(); const otro = await crearUsuarioDePrueba();
    const tel = crearTelefono();
    const op = await request(app).post('/api/auth/passkey/registro/opciones').set('Authorization', `Bearer ${tokenPara(u)}`).set('Origin', ORIGEN).send({});
    const r = await request(app).post('/api/auth/passkey/registro/verificar').set('Authorization', `Bearer ${tokenPara(otro)}`).set('Origin', ORIGEN)
      .send({ respuesta: tel.registrar(op.body.options), desafio: op.body.desafio });
    expect(r.status).toBe(400);
    expect(await prisma.passkeyCredencial.count()).toBe(0);
  });
});
