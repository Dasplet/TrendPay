import type { Prisma } from '@prisma/client';

// Lo que se escribe en el buscador como valor: "209.900", "209900", "$ 209.900" o "209.900,50" → 209900 (o 209900.5).
// Si no parece un valor en pesos, null.
export function montoDeBusqueda(texto: string): number | null {
  const limpio = texto.replaceAll(/[\s$]/g, '').replace(/^COP/i, '');
  if (!/^\d[\d.]*(,\d{1,2})?$/.test(limpio)) return null;
  const n = Number(limpio.replaceAll('.', '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Número del ticket de Kushki (el del voucher del datáfono o del pago QR), si el movimiento lo tiene guardado
export function ticketDe(metadata: unknown): string | null {
  const t = (metadata as { ticketNumber?: unknown } | null)?.ticketNumber;
  return typeof t === 'string' && t ? t : typeof t === 'number' ? String(t) : null;
}

// Buscador de transacciones: por número (código TrendPay o ticket de Kushki), descripción, usuario o valor exacto
// (cobrado o lo que movió el saldo, entrando o saliendo).
export function filtroDeBusqueda(q: string): Prisma.TransactionWhereInput {
  const texto = q.trim();
  if (!texto) return {};
  const monto = montoDeBusqueda(texto);
  return {
    OR: [
      { codigo: { contains: texto, mode: 'insensitive' } },
      { descripcion: { contains: texto, mode: 'insensitive' } },
      { user: { nombre: { contains: texto, mode: 'insensitive' } } },
      { metadata: { path: ['ticketNumber'], string_contains: texto } },
      ...(monto ? [{ montoBruto: monto }, { montoNeto: monto }, { montoNeto: -monto }] : []),
    ],
  };
}
