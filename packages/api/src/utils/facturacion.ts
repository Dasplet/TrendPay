import { prisma } from '../index';

// ══════════════════════════════════════
// COMISIONES DEL MES (base para la factura electrónica de TrendPay)
// ══════════════════════════════════════
// Por empresa (cuenta principal, con sus tiendas): cuántas operaciones pagaron comisión en el mes, sobre qué valor y cuánto se cobró,
// separado por canal. Es lo que TrendPay le factura a cada empresa. Mes en hora de Colombia. El reembolso de una venta no devuelve la
// comisión, así que no la resta.

const DESFASE_COLOMBIA_MS = 5 * 3_600_000; // Colombia es UTC-5 todo el año

export function rangoDelMes(mes: string): { desde: Date; hasta: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(mes);
  if (!m) return null;
  const anio = Number(m[1]), num = Number(m[2]);
  if (num < 1 || num > 12 || anio < 2020 || anio > 2100) return null;
  return {
    desde: new Date(Date.UTC(anio, num - 1, 1) + DESFASE_COLOMBIA_MS),
    hasta: new Date(Date.UTC(anio, num, 1) + DESFASE_COLOMBIA_MS),
  };
}

// El mes actual en Colombia, "AAAA-MM"
export function mesActual(ahora = new Date()): string {
  const local = new Date(ahora.getTime() - DESFASE_COLOMBIA_MS);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}

export type CanalFactura = 'datafono' | 'qr' | 'web' | 'smartlink' | 'pse' | 'tarjeta' | 'envio' | 'otro';
export const ETIQUETAS_CANAL: Record<CanalFactura, string> = {
  datafono: 'Ventas con datáfono', qr: 'Cobros por QR Bre-B', web: 'Pagos en la página web', smartlink: 'Pagos por Smartlink',
  pse: 'Recargas por PSE', tarjeta: 'Recargas con tarjeta', envio: 'Envíos entre cuentas', otro: 'Otras operaciones',
};

export function canalDe(t: { categoria: string; descripcion: string; metadata: unknown }): CanalFactura {
  const terminal = (t.metadata as { terminal?: unknown } | null)?.terminal;
  if (t.categoria === 'datafono') return 'datafono';
  if (t.categoria === 'pago_web') return typeof terminal === 'string' && terminal.startsWith('LINK-') ? 'smartlink' : 'web';
  if (t.categoria === 'consigna') {
    if (t.descripcion.startsWith('Cobro Bre-B')) return 'qr';
    if (t.descripcion.startsWith('Consignación PSE')) return 'pse';
    return 'tarjeta';
  }
  if (t.categoria === 'envio') return 'envio';
  return 'otro';
}

export interface FilaCanal { canal: CanalFactura; etiqueta: string; operaciones: number; valor: number; comision: number }
export interface ComisionesEmpresa { titularId: string; nombre: string; documento: string; correo: string; operaciones: number; valor: number; comision: number; porCanal: FilaCanal[] }

export async function comisionesDelMes(mes: string, titularId?: string): Promise<{ mes: string; desde: Date; hasta: Date; empresas: ComisionesEmpresa[]; total: { operaciones: number; valor: number; comision: number } } | null> {
  const rango = rangoDelMes(mes);
  if (!rango) return null;
  const movimientos = await prisma.transaction.findMany({
    where: {
      status: 'exitosa', comisionValor: { gt: 0 }, createdAt: { gte: rango.desde, lt: rango.hasta },
      wallet: { user: { esDemo: false, ...(titularId ? { id: titularId } : {}) } },
    },
    select: { categoria: true, descripcion: true, metadata: true, montoBruto: true, comisionValor: true, wallet: { select: { userId: true } } },
  });

  const porEmpresa = new Map<string, Map<CanalFactura, FilaCanal>>();
  for (const t of movimientos) {
    const canal = canalDe(t);
    const filas = porEmpresa.get(t.wallet.userId) ?? new Map<CanalFactura, FilaCanal>();
    porEmpresa.set(t.wallet.userId, filas);
    const f = filas.get(canal) ?? { canal, etiqueta: ETIQUETAS_CANAL[canal], operaciones: 0, valor: 0, comision: 0 };
    filas.set(canal, f);
    f.operaciones += 1;
    f.valor += Number(t.montoBruto);
    f.comision += Number(t.comisionValor);
  }

  const usuarios = await prisma.user.findMany({ where: { id: { in: [...porEmpresa.keys()] } }, select: { id: true, nombre: true, cedula: true, correo: true } });
  const orden = Object.keys(ETIQUETAS_CANAL);
  const empresas: ComisionesEmpresa[] = usuarios.map((u) => {
    const porCanal = [...porEmpresa.get(u.id)!.values()].sort((a, b) => orden.indexOf(a.canal) - orden.indexOf(b.canal));
    return {
      titularId: u.id, nombre: u.nombre, documento: u.cedula, correo: u.correo,
      operaciones: porCanal.reduce((s, f) => s + f.operaciones, 0),
      valor: porCanal.reduce((s, f) => s + f.valor, 0),
      comision: porCanal.reduce((s, f) => s + f.comision, 0),
      porCanal,
    };
  }).sort((a, b) => b.comision - a.comision);

  return {
    mes, desde: rango.desde, hasta: rango.hasta, empresas,
    total: { operaciones: empresas.reduce((s, e) => s + e.operaciones, 0), valor: empresas.reduce((s, e) => s + e.valor, 0), comision: empresas.reduce((s, e) => s + e.comision, 0) },
  };
}
