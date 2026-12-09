import { prisma } from '../index';
import { logger } from './logger';
import { pasarAlDatafono, PREFIJO_SIN_IDENTIFICAR } from './identificarDatafonos';

// ══════════════════════════════════════
// MODO CAJA: EL CAJERO ANOTA LA VENTA EN EL DATÁFONO
// ══════════════════════════════════════
// Kushki no dice en qué aparato se hizo cada venta. En "modo caja" la app de TrendPay, abierta en el propio datáfono, sabe qué caja
// es (se elige una vez en ese aparato) y el cajero anota el monto de cada venta que acaba de cobrar. Aquí cada marca se empareja con
// la venta "sin identificar" de la empresa que tenga el mismo monto y la hora más cercana, y esa venta pasa a la caja de la marca.
// El dinero no se toca: solo cambia a qué datáfono y a qué tienda pertenece la venta.

// La venta de Kushki tiene la hora del cobro; el cajero la anota un momento después (o, si se adelanta, un poco antes)
export const ANTES_MS = 3 * 60_000;   // la marca puede ser hasta 3 min ANTERIOR a la venta
export const DESPUES_MS = 15 * 60_000; // y hasta 15 min POSTERIOR
const VIGENCIA_MS = 24 * 3_600_000;    // las marcas sin pareja se siguen intentando emparejar durante un día

// Empareja las marcas pendientes de una empresa; devuelve cuántas ventas pasaron a su caja
export async function emparejarMarcas(titularId: string): Promise<number> {
  const marcas = await prisma.marcaVentaCaja.findMany({
    where: { titularId, cobroId: null, createdAt: { gte: new Date(Date.now() - VIGENCIA_MS) } },
    orderBy: { createdAt: 'asc' },
  });
  if (marcas.length === 0) return 0;

  const desde = new Date(Math.min(...marcas.map((m) => m.createdAt.getTime())) - DESPUES_MS);
  const hasta = new Date(Math.max(...marcas.map((m) => m.createdAt.getTime())) + ANTES_MS);
  const ventas = await prisma.cobroDatafono.findMany({
    where: {
      tipo: 'cobro', origen: 'terminal', estado: 'aprobado',
      createdAt: { gte: desde, lte: hasta },
      terminal: { titularId, serial: { startsWith: PREFIJO_SIN_IDENTIFICAR } },
    },
    select: { id: true, monto: true, createdAt: true },
  });
  if (ventas.length === 0) return 0;

  // Todas las parejas posibles (mismo monto, hora dentro del margen), de la más cercana en el tiempo a la más lejana
  const parejas: { marca: (typeof marcas)[number]; ventaId: string; distancia: number }[] = [];
  for (const marca of marcas) {
    for (const v of ventas) {
      if (!v.monto.equals(marca.monto)) continue;
      const dif = marca.createdAt.getTime() - v.createdAt.getTime(); // positivo: la marca vino después de la venta
      if (dif < -ANTES_MS || dif > DESPUES_MS) continue;
      parejas.push({ marca, ventaId: v.id, distancia: Math.abs(dif) });
    }
  }
  parejas.sort((a, b) => a.distancia - b.distancia);

  const terminales = new Map((await prisma.terminalKushki.findMany({ where: { id: { in: [...new Set(marcas.map((m) => m.terminalId))] } } })).map((t) => [t.id, t]));
  const marcasUsadas = new Set<string>();
  const ventasUsadas = new Set<string>();
  let emparejadas = 0;
  for (const p of parejas) {
    if (marcasUsadas.has(p.marca.id) || ventasUsadas.has(p.ventaId)) continue;
    const terminal = terminales.get(p.marca.terminalId);
    if (!terminal) continue;
    try {
      // Se reserva la marca primero (y la venta queda única en cobroId): si otra ejecución ya la tomó, no se mueve nada
      const r = await prisma.marcaVentaCaja.updateMany({ where: { id: p.marca.id, cobroId: null }, data: { cobroId: p.ventaId } });
      if (r.count === 0) { marcasUsadas.add(p.marca.id); continue; }
      await pasarAlDatafono(p.ventaId, terminal, 'marca_de_caja');
      marcasUsadas.add(p.marca.id);
      ventasUsadas.add(p.ventaId);
      emparejadas++;
    } catch (err: any) {
      if (err?.code === 'P2002') { ventasUsadas.add(p.ventaId); continue; } // esa venta ya la tomó otra marca
      logger.error('No se pudo pasar la venta a la caja marcada', { err: err.message, marcaId: p.marca.id, cobroId: p.ventaId });
      await prisma.marcaVentaCaja.updateMany({ where: { id: p.marca.id, cobroId: p.ventaId }, data: { cobroId: null } }).catch(() => undefined);
    }
  }
  return emparejadas;
}

// Lo corre el reloj de sincronización: las ventas llegan de Kushki cada 2 minutos, normalmente después de que el cajero las anotó
export async function emparejarMarcasDeTodas(): Promise<void> {
  const empresas = await prisma.marcaVentaCaja.findMany({
    where: { cobroId: null, createdAt: { gte: new Date(Date.now() - VIGENCIA_MS) } },
    distinct: ['titularId'],
    select: { titularId: true },
  });
  for (const { titularId } of empresas) {
    try {
      const n = await emparejarMarcas(titularId);
      if (n > 0) logger.info('Ventas pasadas a su caja por las marcas del cajero', { titularId, emparejadas: n });
    } catch (err: any) {
      logger.error('Falló el emparejamiento de marcas de caja', { err: err.message, titularId });
    }
  }
}
