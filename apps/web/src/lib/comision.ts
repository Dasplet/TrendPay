'use client';
import { useQuery } from '@tanstack/react-query';
import { walletApi } from '@/lib/api';

// Misma cuenta que hace el servidor: en pesos enteros, redondeando hacia arriba
export function calcularComision(monto: number, pct: number, fija = 0): number {
  const porcentual = Math.ceil((monto * pct) / 100 - 1e-9);
  return (porcentual > 0 ? porcentual : 0) + (fija > 0 ? Math.round(fija) : 0);
}

// Lo que llega a la billetera en un cobro cuya comisión se descuenta (QR Bre-B): nunca pasa del monto
export function netoDeCobro(monto: number, pct: number, fija = 0): { comision: number; neto: number } {
  const comision = Math.min(monto, calcularComision(monto, pct, fija));
  return { comision, neto: monto - comision };
}

// La comisión general vigente (la que fija el administrador). Mientras carga se usa 3%, y se renueva sola en vivo.
export function useComision(): number {
  const { data } = useQuery({
    queryKey: ['wallet-comision'],
    queryFn: () => walletApi.comision().then((r) => Number(r.data.comisionPct)),
  });
  return typeof data === 'number' && Number.isFinite(data) ? data : 3;
}

// Monto que se le muestra al usuario en un movimiento: en las entradas, lo que realmente pagó el cliente (bruto, antes de comisión);
// en las salidas, lo que salió de la billetera (neto). Devuelve el valor absoluto y si el movimiento entra.
export function montoVisible(tx: any): { entra: boolean; monto: number } {
  const neto = Number(tx?.monto_neto ?? tx?.montoNeto ?? 0) || 0;
  const bruto = Number(tx?.monto_bruto ?? tx?.montoBruto ?? 0) || 0;
  const entra = neto > 0;
  return { entra, monto: entra && bruto > 0 ? Math.abs(bruto) : Math.abs(neto) };
}

export const textoPct = (pct: number) => `${Number.isInteger(pct) ? pct : pct.toString().replace('.', ',')}%`;
