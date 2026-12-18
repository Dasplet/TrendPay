// Buscador de movimientos: por número (código TrendPay o ticket de Kushki del voucher), descripción o valor exacto.
// "209.900", "209900" o "$ 209.900" encuentran todos los movimientos de ese valor.

export function montoDeBusqueda(texto: string): number | null {
  const limpio = texto.replaceAll(/[\s$]/g, '').replace(/^COP/i, '');
  if (!/^\d[\d.]*(,\d{1,2})?$/.test(limpio)) return null;
  const n = Number(limpio.replaceAll('.', '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

type Movimiento = { descripcion?: string | null; codigo?: string | null; ticket?: string | null; usuario_nombre?: string | null; tienda?: string | null; monto_bruto?: unknown; monto_neto?: unknown };

export function coincideBusqueda(tx: Movimiento, busqueda: string): boolean {
  const q = busqueda.trim();
  if (!q) return true;
  const monto = montoDeBusqueda(q);
  if (monto !== null && (Number(tx.monto_bruto) === monto || Math.abs(Number(tx.monto_neto)) === monto)) return true;
  const texto = `${tx.descripcion ?? ''} ${tx.codigo ?? ''} ${tx.ticket ?? ''} ${tx.usuario_nombre ?? ''} ${tx.tienda ?? ''}`.toLowerCase();
  return texto.includes(q.toLowerCase());
}

export const AYUDA_BUSQUEDA = 'Buscar por número o valor (ej. 209.900)';
