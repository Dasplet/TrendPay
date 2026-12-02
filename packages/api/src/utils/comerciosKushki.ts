import type { ComercioKushki } from '@prisma/client';
import { prisma } from '../index';
import { encrypt, decrypt } from './security';
import { AMBIENTES_KUSHKI, AmbienteKushki, CredencialesKushki, dispersionHabilitada } from './kushki';

// Branch de Kushki de cada cliente (cuenta padre). La llave privada se guarda cifrada y nunca sale del servidor.

export function cifrarLlavePrivada(llave: string): string {
  return encrypt(llave);
}

export function credencialesDeComercio(c: Pick<ComercioKushki, 'publicMerchantId' | 'privateMerchantIdCif' | 'ambiente'>): CredencialesKushki | null {
  const privateId = decrypt(c.privateMerchantIdCif);
  if (privateId === '****') return null; // no se pudo descifrar (llave de cifrado distinta)
  const baseUrl = AMBIENTES_KUSHKI[c.ambiente as AmbienteKushki] ?? AMBIENTES_KUSHKI.produccion;
  return { publicId: c.publicMerchantId, privateId, baseUrl };
}

// Branch activo de la cuenta padre, o null si el cliente aún no tiene uno. Sin él NO se usa el comercio de
// TrendPay: el dinero entraría a la cuenta equivocada.
export async function comercioDeTitular(titularId: string): Promise<{ comercioId: string; cred: CredencialesKushki } | null> {
  const c = await prisma.comercioKushki.findUnique({ where: { userId: titularId } });
  if (!c?.activo) return null;
  const cred = credencialesDeComercio(c);
  return cred ? { comercioId: c.id, cred } : null;
}

// Llaves con las que se creó un pago, para consultarlo o cancelarlo. Funciona aunque el Branch se haya
// desactivado después. undefined = el pago es del comercio de TrendPay (llaves por defecto).
export async function credencialesDePago(pago: { comercioId: string | null }): Promise<CredencialesKushki | undefined> {
  if (!pago.comercioId) return undefined;
  const c = await prisma.comercioKushki.findUnique({ where: { id: pago.comercioId } });
  const cred = c ? credencialesDeComercio(c) : null;
  if (!cred) throw new Error('No se pudieron recuperar las llaves del Branch de Kushki de este pago');
  return cred;
}

// Con qué llaves se envía el retiro de una cuenta, y si sale directo (sin aprobación de un admin):
// - Cliente con Branch y retiros activados ("directo"): con la cuenta de payouts de TrendPay (llaves de Railway, la opción normal) o con las
//   llaves de su propio Branch, según `dispersionCuenta`. El dinero sale de ese saldo de dispersión, que es de TrendPay o del cliente.
// - Cliente con Branch pero retiros apagados: a mano. NUNCA se paga por Kushki sin que TrendPay lo haya encendido para ese cliente.
// - Cliente sin Branch: llaves de TrendPay con aprobación de un admin si la dispersión global está encendida; si no, a mano.
export type DestinoDispersion =
  | { tipo: 'branch'; comercioId: string; cred: CredencialesKushki }
  | { tipo: 'global'; directo: boolean }
  | { tipo: 'manual' };

export const esDirecto = (d: DestinoDispersion) => d.tipo === 'branch' || (d.tipo === 'global' && d.directo);

export async function destinoDeDispersion(userId: string): Promise<DestinoDispersion> {
  const usuario = await prisma.user.findUnique({ where: { id: userId }, select: { cuentaPadreId: true } });
  const c = await prisma.comercioKushki.findUnique({ where: { userId: usuario?.cuentaPadreId ?? userId } });
  if (!c?.activo) return dispersionHabilitada() ? { tipo: 'global', directo: false } : { tipo: 'manual' };
  if (!c.dispersionActiva) return { tipo: 'manual' };
  if (c.dispersionCuenta === 'branch') {
    const cred = credencialesDeComercio(c);
    return cred ? { tipo: 'branch', comercioId: c.id, cred } : { tipo: 'manual' };
  }
  return dispersionHabilitada() ? { tipo: 'global', directo: true } : { tipo: 'manual' };
}

export function terminaEn(llave: string): string {
  return llave ? `…${llave.slice(-4)}` : '';
}

// Secretos con los que se puede verificar un aviso de Kushki: el de Railway (comercio de TrendPay) y el Webhook signature de
// cada Branch de cliente. Cada comercio firma con el suyo. Basta con que coincida uno: el aviso nunca decide nada
// por sí solo, el resultado siempre se confirma consultando la API de Kushki.
export async function secretosDeWebhook(): Promise<string[]> {
  const secretos: string[] = [];
  if (process.env.KUSHKI_WEBHOOK_SECRET) secretos.push(process.env.KUSHKI_WEBHOOK_SECRET);
  const branches = await prisma.comercioKushki.findMany({ where: { activo: true, webhookSecretCif: { not: null } }, select: { webhookSecretCif: true } });
  for (const b of branches) {
    const secreto = b.webhookSecretCif ? decrypt(b.webhookSecretCif) : '****';
    if (secreto && secreto !== '****' && !secretos.includes(secreto)) secretos.push(secreto);
  }
  return secretos;
}
