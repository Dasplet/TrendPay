import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { prisma } from '../index';

// Orden pensado para respetar las foreign keys del schema.
export async function limpiarBaseDeDatos() {
  await prisma.kushkiWebhookLog.deleteMany();
  await prisma.vinculacionArchivo.deleteMany();
  await prisma.vinculacionDocumento.deleteMany();
  await prisma.vinculacion.deleteMany();
  await prisma.eventoDatafono.deleteMany();
  await prisma.marcaVentaCaja.deleteMany();
  await prisma.cobroDatafono.deleteMany();
  await prisma.terminalKushki.deleteMany();
  await prisma.comercioKushkiOne.deleteMany();
  await prisma.transaction.deleteMany();
  await prisma.qrCode.deleteMany();
  await prisma.withdrawal.deleteMany();
  await prisma.rapydPayment.deleteMany();
  await prisma.kushkiPayment.deleteMany();
  await prisma.comercioKushki.deleteMany();
  await prisma.bankAccount.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.userAuditLog.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.session.deleteMany();
  await prisma.wallet.deleteMany();
  await prisma.user.deleteMany();
  // La migración de la tarifa (3,5% + $450) deja esas cifras en la base; las pruebas parten de los valores por defecto del código
  await prisma.config.deleteMany({ where: { OR: [{ clave: { in: ['comision_pct', 'comision_breb_pct', 'comision_datafono_pct', 'comision_fija', 'monto_minimo_retiro', 'limite_diario'] } }, { clave: { startsWith: 'limite_diario:' } }, { clave: { startsWith: 'comision_datafono_pct:' } }] } });
}

let contador = 0;

export async function crearUsuarioDePrueba(opts: { saldo?: number; nombre?: string; rol?: string } = {}) {
  contador += 1;
  const sufijo = `${Date.now()}${contador}`.slice(-10);
  const pinHash = await bcrypt.hash('1234', 4);
  return prisma.user.create({
    data: {
      cedula: `T${sufijo}`,
      nombre: opts.nombre || `Usuario Prueba ${sufijo}`,
      correo: `test${sufijo}@trendpay.test`,
      pinHash,
      rol: opts.rol || 'usuario',
      wallet: { create: { saldo: opts.saldo ?? 0 } },
    },
    include: { wallet: true },
  });
}

export function tokenPara(user: { id: string; cedula: string; nombre: string; rol: string; subRol?: string | null }) {
  return jwt.sign(
    { id: user.id, cedula: user.cedula, nombre: user.nombre, rol: user.rol, subRol: user.subRol ?? null },
    process.env.JWT_SECRET!,
    { expiresIn: '15m' }
  );
}

// Subcuenta empresarial: sin billetera propia, opera sobre la del padre.
export async function crearSubcuentaDePrueba(
  padreId: string,
  permisos: { permisoVerSaldo?: boolean; permisoRecargar?: boolean; permisoEnviar?: boolean; permisoRetirar?: boolean } = {}
) {
  contador += 1;
  const sufijo = `${Date.now()}${contador}`.slice(-10);
  const pinHash = await bcrypt.hash('1234', 4);
  return prisma.user.create({
    data: {
      cedula: `S${sufijo}`,
      nombre: `Subcuenta Prueba ${sufijo}`,
      correo: `sub${sufijo}@trendpay.test`,
      pinHash,
      cuentaPadreId: padreId,
      ...permisos,
    },
  });
}
