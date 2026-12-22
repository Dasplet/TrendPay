import { prisma } from '../index';
import { rangoHistorial } from '../routes/wallet';

// Tope diario de retiros por empresa (la cuenta principal y todas sus tiendas suman juntas). Hay un límite general y cada
// empresa puede tener el suyo; sin uno propio se usa el general. Se administra en Admin → Retiros.
const CLAVE_GENERAL = 'limite_diario';
const claveDe = (titularId: string) => `${CLAVE_GENERAL}:${titularId}`;

export const LIMITE_RETIRO_POR_DEFECTO = 3_000_000;
export const LIMITE_RETIRO_MINIMO = 5_000;
export const LIMITE_RETIRO_MAXIMO = 1_000_000_000;

function leer(valor: string | undefined): number | null {
  const n = valor === undefined ? Number.NaN : Number.parseFloat(valor);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function limiteGeneral(): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave: CLAVE_GENERAL } });
  return leer(cfg?.valor) ?? LIMITE_RETIRO_POR_DEFECTO;
}

export async function limiteDe(titularId: string): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave: claveDe(titularId) } });
  return leer(cfg?.valor) ?? limiteGeneral();
}

// Los límites propios que existen, por empresa
export async function limitesPropios(): Promise<Map<string, number>> {
  const filas = await prisma.config.findMany({ where: { clave: { startsWith: `${CLAVE_GENERAL}:` } } });
  const propios = new Map<string, number>();
  for (const f of filas) {
    const n = leer(f.valor);
    if (n !== null) propios.set(f.clave.slice(CLAVE_GENERAL.length + 1), n);
  }
  return propios;
}

// Sin titular cambia el general; con titular, el de esa empresa (null = vuelve a usar el general)
export async function guardarLimite(limite: number | null, titularId?: string): Promise<void> {
  const clave = titularId ? claveDe(titularId) : CLAVE_GENERAL;
  if (limite === null) {
    await prisma.config.deleteMany({ where: { clave } });
    return;
  }
  await prisma.config.upsert({ where: { clave }, create: { clave, valor: String(limite) }, update: { valor: String(limite) } });
}

// Lo que ya cuenta para el tope de hoy (día de Colombia): todo lo que no fue rechazado
export const retirosDeHoy = () => ({ createdAt: rangoHistorial('hoy'), status: { in: ['pendiente', 'en_proceso', 'procesado'] } });

export async function retiradoHoy(miembros: string[]): Promise<number> {
  const r = await prisma.withdrawal.aggregate({ where: { userId: { in: miembros }, ...retirosDeHoy() }, _sum: { monto: true } });
  return Number(r._sum.monto ?? 0);
}
