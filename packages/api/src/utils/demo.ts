import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../index';
import { encrypt } from './security';
import { PERMISOS_SEDE } from './cuentas';
import { comisionDatafono, comisionDescontada, comisionBrebPct, comisionFijaPesos } from './comision';
import { comisionDatafonoDeEmpresa } from './datafonos';
import { PREFIJO_DEMO } from './esDemo';
import { logger } from './logger';

// ══ Cuenta demo ══
// Una empresa ficticia (con una tienda y dos datáfonos) para mostrarle la aplicación a clientes nuevos. Su dinero es ficticio:
// los cobros con QR y con datáfono se "pagan solos" a los pocos segundos y los retiros se marcan enviados sin tocar ningún banco.
// No aparece en las cifras ni en los listados del panel de administración. "Reiniciar" la devuelve a su historial de ejemplo.

export const SEDES_DEMO = [
  { sufijo: '01', nombre: 'Tienda Centro', cajas: ['Caja 1', 'Caja 2'] },
] as const;

export class ErrorDemo extends Error {
  constructor(public status: number, mensaje: string) { super(mensaje); }
}

const codigoDemo = (prefijo: string) => `${prefijo}-${randomUUID().slice(0, 8).toUpperCase()}`;

// Generador pseudoaleatorio con semilla: el historial de ejemplo es siempre el mismo
function aleatorio(semilla: number) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DESFASE_COLOMBIA_MS = 5 * 3_600_000;
const DIAS_DE_HISTORIA = 14;
const MONTOS_DATAFONO = [12_000, 18_500, 25_000, 32_900, 45_000, 49_900, 68_000, 89_900, 120_000, 154_000, 210_000];
const MONTOS_QR = [8_000, 15_000, 22_000, 35_000, 54_000];

export interface DatosNuevaDemo { cedula: string; nombre: string; pin: string }

// La demo no pide correo: lleva uno que no existe (dominio .invalid), así ningún aviso sale a una persona real
const correoDemo = (cedula: string) => `demo-${cedula}@trendpay.invalid`;

// Crea la empresa demo con su tienda (cédula de la empresa + "01", mismo PIN), datáfonos, cuenta bancaria e historial
export async function crearCuentaDemo(d: DatosNuevaDemo): Promise<{ titularId: string }> {
  const cedulas = [d.cedula, ...SEDES_DEMO.map((s) => d.cedula + s.sufijo)];
  const usadas = await prisma.user.findMany({ where: { cedula: { in: cedulas } }, select: { cedula: true } });
  if (usadas.length) throw new ErrorDemo(400, `Ya hay una cuenta con la cédula ${usadas.map((u) => u.cedula).join(', ')}`);

  const pinHash = await bcrypt.hash(d.pin, Number.parseInt(process.env.BCRYPT_ROUNDS || '12'));
  const titularId = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.user.create({
      data: {
        id: titularId, cedula: d.cedula, nombre: d.nombre, correo: correoDemo(d.cedula), ciudad: 'Bogotá', pinHash, rol: 'usuario',
        esDemo: true, kycVerificado: true, kycNivel: 2, wallet: { create: { saldo: 0 } },
      },
    });
    let n = 0;
    for (const s of SEDES_DEMO) {
      const sedeId = randomUUID();
      await tx.user.create({
        data: { id: sedeId, cedula: d.cedula + s.sufijo, nombre: s.nombre, correo: correoDemo(d.cedula), ciudad: 'Bogotá', pinHash, rol: 'usuario', esDemo: true, kycVerificado: true, cuentaPadreId: titularId, ...PERMISOS_SEDE },
      });
      for (const caja of s.cajas) {
        n += 1;
        await tx.terminalKushki.create({ data: { serial: `${PREFIJO_DEMO}${titularId.slice(0, 8).toUpperCase()}-${n}`, alias: caja, titularId, sedeId } });
      }
    }
    await tx.bankAccount.create({
      data: { userId: titularId, bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', numeroCuenta: encrypt('00012345678'), cedulaTitular: encrypt(d.cedula), nombreTitular: d.nombre, alias: 'Cuenta de ejemplo' },
    });
  });
  await sembrarHistorial(titularId);
  logger.info('Cuenta demo creada', { titularId });
  return { titularId };
}

async function titularDemo(titularId: string) {
  const u = await prisma.user.findUnique({ where: { id: titularId }, select: { esDemo: true, cuentaPadreId: true, eliminadoAt: true } });
  // Nunca se toca una cuenta real: solo una empresa demo (no una de sus tiendas)
  if (!u || !u.esDemo || u.cuentaPadreId || u.eliminadoAt) throw new ErrorDemo(404, 'Cuenta demo no encontrada');
}

// Borra todo lo que se hizo en la demo y vuelve a poner su historial de ejemplo. Los usuarios, el PIN, los datáfonos y las
// cuentas bancarias se conservan.
export async function reiniciarCuentaDemo(titularId: string): Promise<void> {
  await titularDemo(titularId);
  const sedes = await prisma.user.findMany({ where: { cuentaPadreId: titularId }, select: { id: true } });
  const miembros = [titularId, ...sedes.map((s) => s.id)];
  const wallet = await prisma.wallet.findUnique({ where: { userId: titularId } });
  if (!wallet) throw new ErrorDemo(404, 'Cuenta demo sin billetera');
  const terminales = (await prisma.terminalKushki.findMany({ where: { titularId }, select: { id: true } })).map((t) => t.id);

  await prisma.$transaction([
    prisma.marcaVentaCaja.deleteMany({ where: { titularId } }),
    prisma.cobroDatafono.deleteMany({ where: { OR: [{ terminalId: { in: terminales } }, { userId: { in: miembros } }] } }),
    prisma.transaction.deleteMany({ where: { OR: [{ walletId: wallet.id }, { userId: { in: miembros } }] } }),
    prisma.qrCode.deleteMany({ where: { walletId: wallet.id } }),
    prisma.kushkiPayment.deleteMany({ where: { userId: { in: miembros } } }),
    prisma.withdrawal.deleteMany({ where: { userId: { in: miembros } } }),
    prisma.notification.deleteMany({ where: { userId: { in: miembros } } }),
    prisma.wallet.update({ where: { id: wallet.id }, data: { saldo: 0 } }),
  ]);
  await sembrarHistorial(titularId);
  logger.info('Cuenta demo reiniciada', { titularId });
}

// Borra la empresa demo por completo: ella, su tienda, sus datáfonos y todos sus movimientos. A diferencia de una cuenta real, aquí
// no hay dinero ni contabilidad que conservar, así que no espera ningún plazo y la cédula queda libre para crear otra demo.
export async function eliminarCuentaDemo(titularId: string): Promise<void> {
  await titularDemo(titularId);
  await prisma.$transaction(async (tx) => {
    const sedes = await tx.user.findMany({ where: { cuentaPadreId: titularId }, select: { id: true, esDemo: true } });
    // Por seguridad: si una cuenta real colgara de esta empresa, no se borra nada
    if (sedes.some((s) => !s.esDemo)) throw new ErrorDemo(409, 'Esta empresa demo tiene una cuenta real asociada; no se borró nada');
    const miembros = [titularId, ...sedes.map((s) => s.id)];
    const deMiembros = { userId: { in: miembros } };
    const billeteras = (await tx.wallet.findMany({ where: deMiembros, select: { id: true } })).map((w) => w.id);
    const terminales = (await tx.terminalKushki.findMany({ where: { titularId: { in: miembros } }, select: { id: true } })).map((t) => t.id);

    await tx.marcaVentaCaja.deleteMany({ where: { titularId } });
    await tx.cobroDatafono.deleteMany({ where: { OR: [{ terminalId: { in: terminales } }, deMiembros] } });
    await tx.terminalKushki.deleteMany({ where: { id: { in: terminales } } });
    await tx.transaction.deleteMany({ where: { OR: [{ walletId: { in: billeteras } }, deMiembros] } });
    await tx.qrCode.deleteMany({ where: { walletId: { in: billeteras } } });
    await tx.kushkiPayment.deleteMany({ where: deMiembros });
    await tx.rapydPayment.deleteMany({ where: deMiembros });
    await tx.withdrawal.deleteMany({ where: deMiembros });
    await tx.bankAccount.deleteMany({ where: deMiembros });
    await tx.comercioKushki.deleteMany({ where: deMiembros });
    await tx.comercioKushkiOne.deleteMany({ where: deMiembros });
    await tx.userAuditLog.deleteMany({ where: deMiembros });
    await tx.auditLog.deleteMany({ where: deMiembros });
    await tx.referral.deleteMany({ where: { OR: [{ referidorId: { in: miembros } }, { referidoId: { in: miembros } }] } });
    await tx.user.updateMany({ where: { referidoPorId: { in: miembros } }, data: { referidoPorId: null } });
    await tx.config.deleteMany({ where: { clave: { in: [`comision_datafono_pct:${titularId}`, `limite_diario:${titularId}`] } } });
    await tx.wallet.deleteMany({ where: { id: { in: billeteras } } });
    // Sesiones, notificaciones, huellas y códigos se borran en cascada con cada usuario
    await tx.user.deleteMany({ where: { cuentaPadreId: titularId, esDemo: true } });
    await tx.user.deleteMany({ where: { id: titularId, esDemo: true } });
  }, { timeout: 30_000 });
  logger.info('Cuenta demo eliminada', { titularId });
}

// Historial de ejemplo de las últimas dos semanas: ventas con datáfono y cobros con QR en las dos tiendas y un retiro.
// Cada movimiento lleva la comisión vigente y el saldo antes/después encadenado, igual que uno real.
async function sembrarHistorial(titularId: string): Promise<void> {
  const wallet = await prisma.wallet.findUnique({ where: { userId: titularId } });
  if (!wallet) return;
  const titular = await prisma.user.findUnique({ where: { id: titularId }, select: { nombre: true, cedula: true } });
  const terminales = await prisma.terminalKushki.findMany({ where: { titularId, activo: true, sedeId: { not: null } }, orderBy: { serial: 'asc' } });
  const sedes = await prisma.user.findMany({ where: { cuentaPadreId: titularId }, orderBy: { cedula: 'asc' }, select: { id: true } });
  if (!terminales.length || !sedes.length) return;

  const [pctDatafono, pctQr, fija] = await Promise.all([comisionDatafonoDeEmpresa(titularId), comisionBrebPct(), comisionFijaPesos()]);
  const azar = aleatorio(20261216);
  const elegir = <T>(lista: readonly T[]) => lista[Math.floor(azar() * lista.length)];

  type Evento = { cuando: Date; tipo: 'datafono' | 'qr' | 'retiro'; monto: number; terminal?: typeof terminales[number]; sedeId?: string };
  const eventos: Evento[] = [];
  const ahora = Date.now();
  const local = new Date(ahora - DESFASE_COLOMBIA_MS);
  const hoy = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  for (let d = DIAS_DE_HISTORIA - 1; d >= 0; d--) {
    const dia = hoy - d * 86_400_000;
    const enHora = (h: number) => new Date(dia + h * 3_600_000 + Math.floor(azar() * 3_600_000) + DESFASE_COLOMBIA_MS);
    const ventas = 3 + Math.floor(azar() * 4);
    for (let i = 0; i < ventas; i++) {
      const terminal = elegir(terminales);
      eventos.push({ cuando: enHora(9 + Math.floor(azar() * 10)), tipo: 'datafono', monto: elegir(MONTOS_DATAFONO), terminal, sedeId: terminal.sedeId! });
    }
    const qrs = 1 + Math.floor(azar() * 2);
    for (let i = 0; i < qrs; i++) eventos.push({ cuando: enHora(10 + Math.floor(azar() * 8)), tipo: 'qr', monto: elegir(MONTOS_QR), sedeId: elegir(sedes).id });
    if (d === 6) eventos.push({ cuando: enHora(19), tipo: 'retiro', monto: 0 });
  }
  const pasados = eventos.filter((e) => e.cuando.getTime() < ahora - 10 * 60_000).sort((a, b) => a.cuando.getTime() - b.cuando.getTime());

  let saldo = 0;
  const transacciones: Prisma.TransactionCreateManyInput[] = [];
  const cobros: Prisma.CobroDatafonoCreateManyInput[] = [];
  const pagos: Prisma.KushkiPaymentCreateManyInput[] = [];
  const retiros: Prisma.WithdrawalCreateManyInput[] = [];
  for (const e of pasados) {
    if (e.tipo === 'datafono') {
      const comision = comisionDatafono(e.monto, pctDatafono, fija);
      const neto = e.monto - comision;
      const clientTransactionId = randomUUID();
      const ticketNumber = `DEMO${e.cuando.getTime()}${Math.floor(azar() * 1000)}`;
      cobros.push({ terminalId: e.terminal!.id, userId: e.sedeId!, clientTransactionId, monto: e.monto, comisionPct: pctDatafono, comisionFija: fija, estado: 'aprobado', origen: 'terminal', ticketNumber, transactionReference: `${PREFIJO_DEMO}${randomUUID()}`, createdAt: e.cuando, updatedAt: e.cuando });
      transacciones.push({ walletId: wallet.id, userId: e.sedeId!, sedeId: e.sedeId, codigo: codigoDemo('DTF'), categoria: 'datafono', descripcion: `Cobro con datáfono · ${e.terminal!.alias}`, montoBruto: e.monto, comisionPct: pctDatafono, comisionValor: comision, montoNeto: neto, saldoAntes: saldo, saldoDespues: saldo + neto, status: 'exitosa', metadata: { terminal: e.terminal!.serial, clientTransactionId, ticketNumber }, createdAt: e.cuando });
      saldo += neto;
    } else if (e.tipo === 'qr') {
      const comision = comisionDescontada(e.monto, pctQr, fija);
      const neto = e.monto - comision;
      pagos.push({ userId: e.sedeId!, reference: `${PREFIJO_DEMO}${randomUUID()}`, metodo: 'breb', monto: e.monto, comisionPct: pctQr, comisionFija: fija, estado: 'completado', createdAt: e.cuando, updatedAt: e.cuando });
      transacciones.push({ walletId: wallet.id, userId: e.sedeId!, sedeId: e.sedeId, codigo: codigoDemo('DEP'), categoria: 'consigna', descripcion: 'Cobro Bre-B por QR vía Kushki', montoBruto: e.monto, comisionPct: pctQr, comisionValor: comision, montoNeto: neto, saldoAntes: saldo, saldoDespues: saldo + neto, status: 'exitosa', createdAt: e.cuando });
      saldo += neto;
    } else {
      const monto = Math.floor((saldo * 0.6) / 100_000) * 100_000;
      if (monto <= 0) continue;
      const id = randomUUID();
      retiros.push({ id, userId: titularId, bancoNombre: 'Bancolombia', tipoCuenta: 'ahorros', nombreTitular: titular?.nombre ?? 'Empresa demo', numeroCuenta: encrypt('00012345678'), cedulaTitular: encrypt(titular?.cedula ?? ''), monto, montoNeto: monto, status: 'procesado', notasAdmin: 'Retiro de demostración: no salió dinero real', aprobadoAt: e.cuando, createdAt: e.cuando, updatedAt: e.cuando });
      transacciones.push({ walletId: wallet.id, userId: titularId, codigo: codigoDemo('RET'), categoria: 'retiro', descripcion: 'Retiro a Bancolombia', montoBruto: monto, comisionPct: 0, comisionValor: 0, montoNeto: -monto, saldoAntes: saldo, saldoDespues: saldo - monto, status: 'exitosa', metadata: { withdrawalId: id }, createdAt: e.cuando });
      saldo -= monto;
    }
  }

  await prisma.$transaction([
    prisma.cobroDatafono.createMany({ data: cobros }),
    prisma.kushkiPayment.createMany({ data: pagos }),
    prisma.withdrawal.createMany({ data: retiros }),
    prisma.transaction.createMany({ data: transacciones }),
    prisma.wallet.update({ where: { id: wallet.id }, data: { saldo } }),
  ]);
}

// Retiro en la cuenta demo: se descuenta el saldo y queda "enviado" de inmediato. No sale dinero ni se llama a ningún banco.
export async function retiroDemo(opts: { titularId: string; userId: string; bancoNombre: string; tipoCuenta: string; nombreTitular: string; numeroCuenta: string; cedulaTitular: string; monto: number; concepto: string }): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const wallet = await tx.wallet.findUnique({ where: { userId: opts.titularId } });
    if (!wallet) throw new ErrorDemo(404, 'Billetera no encontrada');
    const debito = await tx.wallet.updateMany({ where: { id: wallet.id, saldo: { gte: opts.monto } }, data: { saldo: { decrement: opts.monto } } });
    if (debito.count === 0) throw new ErrorDemo(400, 'Saldo insuficiente');
    const saldoDespues = Number((await tx.wallet.findUnique({ where: { id: wallet.id } }))!.saldo);
    const retiro = await tx.withdrawal.create({
      data: {
        userId: opts.userId, bancoNombre: opts.bancoNombre, tipoCuenta: opts.tipoCuenta, nombreTitular: opts.nombreTitular,
        numeroCuenta: encrypt(opts.numeroCuenta), cedulaTitular: encrypt(opts.cedulaTitular), monto: opts.monto, montoNeto: opts.monto, concepto: opts.concepto,
        status: 'procesado', aprobadoAt: new Date(), notasAdmin: 'Retiro de demostración: no salió dinero real',
      },
    });
    await tx.transaction.create({
      data: {
        walletId: wallet.id, userId: opts.userId, codigo: codigoDemo('RET'), categoria: 'retiro', descripcion: `Retiro a ${opts.bancoNombre}`,
        montoBruto: opts.monto, comisionPct: 0, comisionValor: 0, montoNeto: -opts.monto, saldoAntes: saldoDespues + opts.monto, saldoDespues,
        status: 'exitosa', metadata: { withdrawalId: retiro.id },
      },
    });
    await tx.notification.create({ data: { userId: opts.userId, tipo: 'ok', titulo: 'Retiro enviado', mensaje: `Tu retiro de ${opts.monto.toLocaleString('es-CO')} COP a ${opts.bancoNombre} fue enviado (demostración)` } });
    return saldoDespues;
  });
}

// Empresas demo, con sus tiendas, para el panel de administración
export async function listarCuentasDemo() {
  const titulares = await prisma.user.findMany({
    where: { esDemo: true, cuentaPadreId: null, eliminadoAt: null },
    include: { wallet: true, subcuentas: { select: { cedula: true, nombre: true }, orderBy: { cedula: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  });
  return titulares.map((t) => ({
    id: t.id, cedula: t.cedula, nombre: t.nombre, correo: t.correo, saldo: Number(t.wallet?.saldo ?? 0), creada: t.createdAt,
    sedes: t.subcuentas.map((s) => ({ cedula: s.cedula, nombre: s.nombre })),
  }));
}
