import { prisma } from '../index';

// La comisión de TrendPay = un porcentaje del monto + una parte fija en pesos (la misma para todos los medios de pago).
// - Recargas con tarjeta y PSE (y envíos entre cuentas): se cobra ENCIMA del monto; el cliente paga monto + comisión.
// - Cobros por QR Bre-B y con datáfono: se DESCUENTA del monto cobrado; el cliente paga el precio exacto y a la billetera
//   le llega el neto.
// El porcentaje lo fija el administrador en Admin → Comisiones (los datáfonos tienen el suyo en Admin → Datáfonos) y la parte
// fija también en Admin → Comisiones. Los retiros no llevan comisión.

export const CLAVE_COMISION_GENERAL = 'comision_pct';
export const COMISION_POR_DEFECTO = 3;
export const COMISION_MAXIMA = 20;

// Parte fija en pesos que se suma al porcentaje, igual para todos los medios de pago
export const CLAVE_COMISION_FIJA = 'comision_fija';
export const COMISION_FIJA_POR_DEFECTO = 0;
export const COMISION_FIJA_MAXIMA = 100_000;

export async function comisionFijaPesos(): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave: CLAVE_COMISION_FIJA } });
  const fija = cfg ? Number.parseFloat(cfg.valor) : COMISION_FIJA_POR_DEFECTO;
  return Number.isFinite(fija) && fija >= 0 && fija <= COMISION_FIJA_MAXIMA ? Math.round(fija) : COMISION_FIJA_POR_DEFECTO;
}

export async function guardarComisionFija(fija: number): Promise<void> {
  await prisma.config.upsert({ where: { clave: CLAVE_COMISION_FIJA }, create: { clave: CLAVE_COMISION_FIJA, valor: String(Math.round(fija)) }, update: { valor: String(Math.round(fija)) } });
}

// Cobros por QR Bre-B: tienen su propia cifra (Config "comision_breb_pct"), que por ahora es 0 mientras se prueba el cobro.
// No usa la comisión general de consignaciones: así cambiar aquella nunca altera lo que se cobra por Bre-B.
export const CLAVE_COMISION_BREB = 'comision_breb_pct';
export const COMISION_BREB_POR_DEFECTO = 0;

export async function comisionBrebPct(): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave: CLAVE_COMISION_BREB } });
  const pct = cfg ? Number.parseFloat(cfg.valor) : COMISION_BREB_POR_DEFECTO;
  return Number.isFinite(pct) && pct >= 0 && pct <= COMISION_MAXIMA ? pct : COMISION_BREB_POR_DEFECTO;
}

export async function comisionGeneralPct(): Promise<number> {
  const cfg = await prisma.config.findUnique({ where: { clave: CLAVE_COMISION_GENERAL } });
  const pct = cfg ? Number.parseFloat(cfg.valor) : COMISION_POR_DEFECTO;
  return Number.isFinite(pct) && pct >= 0 && pct <= COMISION_MAXIMA ? pct : COMISION_POR_DEFECTO;
}

export async function guardarComisionBrebPct(pct: number): Promise<void> {
  await prisma.config.upsert({ where: { clave: CLAVE_COMISION_BREB }, create: { clave: CLAVE_COMISION_BREB, valor: String(pct) }, update: { valor: String(pct) } });
}

export async function guardarComisionGeneralPct(pct: number): Promise<void> {
  await prisma.config.upsert({ where: { clave: CLAVE_COMISION_GENERAL }, create: { clave: CLAVE_COMISION_GENERAL, valor: String(pct) }, update: { valor: String(pct) } });
}

// La comisión de un monto, en pesos enteros: el porcentaje (redondeado hacia arriba, como siempre se ha hecho) más la parte fija
export function calcularComision(monto: number, pct: number, fija = 0): number {
  const porcentual = Math.ceil((monto * pct) / 100 - 1e-9); // el margen evita que un decimal de máquina suba un peso de más
  return (porcentual > 0 ? porcentual : 0) + (fija > 0 ? Math.round(fija) : 0); // sin comisión es 0 (no -0)
}

// Comisión de un cobro que se descuenta de lo cobrado (Bre-B): nunca pasa del monto, para que el neto no sea negativo
export function comisionDescontada(monto: number, pct: number, fija = 0): number {
  return Math.min(monto, calcularComision(monto, pct, fija));
}

// Igual para los datáfonos, que siempre han redondeado el porcentaje al peso más cercano (no hacia arriba)
export function comisionDatafono(monto: number, pct: number, fija = 0): number {
  return Math.min(monto, Math.round((monto * pct) / 100) + (fija > 0 ? Math.round(fija) : 0));
}
