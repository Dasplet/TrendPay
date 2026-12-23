import { prisma } from '../index';

// Lo que Kushki le cobra a TrendPay por cada operación: un porcentaje del valor + un fijo en pesos, por canal. Sirve para calcular
// la rentabilidad (comisión que cobra TrendPay − costo de Kushki). Se editan en Admin → Comisiones. Un canal sin tarifa (null)
// todavía no se sabe cuánto cuesta: su costo no se calcula y la pantalla lo avisa.
export type CanalKushki = 'breb' | 'pse' | 'datafono' | 'tarjeta' | 'payout';
export type Tarifa = { pct: number; fija: number };
export type TarifasKushki = Record<CanalKushki, Tarifa | null> & { ivaPct: number; ivaPayoutPct: number };

export const CANALES_KUSHKI: CanalKushki[] = ['breb', 'pse', 'datafono', 'tarjeta', 'payout'];
const CLAVE = 'tarifas_kushki';

// Propuesta de tarifas de Kushki (Transfer In Bre-B y PSE: 0,50% + $500; PayOut: 0,20% + $2.500). Datáfono y tarjeta en línea
// no venían en la propuesta.
export const TARIFAS_POR_DEFECTO: TarifasKushki = {
  breb: { pct: 0.5, fija: 500 },
  pse: { pct: 0.5, fija: 500 },
  datafono: null,
  tarjeta: null,
  payout: { pct: 0.2, fija: 2500 },
  ivaPct: 0,
  // Los retiros sí llevan 19% sobre la tarifa: así salen los nueve primeros en el reporte de la billetera de Kushki (dic-2026)
  ivaPayoutPct: 19,
};

function tarifaValida(t: unknown): Tarifa | null {
  const v = t as Tarifa | null;
  if (!v || !Number.isFinite(v.pct) || !Number.isFinite(v.fija) || v.pct < 0 || v.pct > 20 || v.fija < 0 || v.fija > 100_000) return null;
  return { pct: v.pct, fija: v.fija };
}

export async function tarifasKushki(): Promise<TarifasKushki> {
  const cfg = await prisma.config.findUnique({ where: { clave: CLAVE } });
  if (!cfg) return { ...TARIFAS_POR_DEFECTO };
  try {
    const guardadas = JSON.parse(cfg.valor) as Partial<TarifasKushki>;
    const r = { ...TARIFAS_POR_DEFECTO };
    for (const c of CANALES_KUSHKI) if (c in guardadas) r[c] = tarifaValida(guardadas[c]);
    for (const k of ['ivaPct', 'ivaPayoutPct'] as const) {
      const iva = guardadas[k];
      if (typeof iva === 'number' && iva >= 0 && iva <= 30) r[k] = iva;
    }
    return r;
  } catch { return { ...TARIFAS_POR_DEFECTO }; }
}

export async function guardarTarifasKushki(t: TarifasKushki): Promise<void> {
  const valor = JSON.stringify(t);
  await prisma.config.upsert({ where: { clave: CLAVE }, create: { clave: CLAVE, valor }, update: { valor } });
}

// Costo de Kushki de un grupo de operaciones: % sobre el valor total + el fijo por cada operación, más el IVA si aplica.
// null si el canal no tiene tarifa.
export function costoKushki(tarifa: Tarifa | null, cantidad: number, valor: number, ivaPct: number): number | null {
  if (!tarifa) return null;
  if (cantidad === 0) return 0;
  return Math.round(((valor * tarifa.pct) / 100 + tarifa.fija * cantidad) * (1 + ivaPct / 100));
}
