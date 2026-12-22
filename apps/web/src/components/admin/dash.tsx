'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';

// Piezas del dashboard: barras de comparación, avisos y enlaces de panel. Un solo acento por gráfica: el naranja marca
// lo que manda y el resto va en gris.

export function clamp(n: number, min = 0, max = 100) {
  return Math.min(max, Math.max(min, Number.isFinite(n) ? n : 0));
}

// ── Fila con barra ── tono: 'acento' para la que manda, 'mal' para lo rechazado
export function BarRow({ label, value, pct, sub, tono = 'neutro' }: Readonly<{ label: string; value: string; pct: number; sub?: string; tono?: 'neutro' | 'acento' | 'mal' }>) {
  return (
    <div className={`adm-barra adm-barra-${tono}`}>
      <div><span>{label}</span><strong>{value}</strong></div>
      <i><b style={{ transform: `scaleX(${clamp(pct) / 100})` }} /></i>
      {sub && <small>{sub}</small>}
    </div>
  );
}

export function LinkPill({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  return <Link href={href} className="tp-enlace">{children}</Link>;
}

// ── Avisos ──
export type NivelAlerta = 'warn' | 'info' | 'ok' | 'danger';

export function AlertItem({ nivel, titulo, detalle, href }: Readonly<{ nivel: NivelAlerta; titulo: string; detalle: string; href?: string }>) {
  const contenido = <><strong>{titulo}</strong><span>{detalle}</span></>;
  const clase = `adm-aviso adm-aviso-${nivel}`;
  return href ? <Link href={href} className={clase}>{contenido}</Link> : <div className={clase}>{contenido}</div>;
}
