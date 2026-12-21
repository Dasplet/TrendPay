'use client';

import { useMemo } from 'react';
import { fmtCOP } from '@/components/user/UserTheme';

type Mes = { clave: string; etiqueta: string; saldo: number };

const compacto = new Intl.NumberFormat('es-CO', { notation: 'compact', maximumFractionDigits: 1 });

// Paso redondo (1, 2 o 5 × 10ⁿ) para que el eje muestre valores fáciles de leer
function pasoRedondo(rango: number) {
  const bruto = rango / 3;
  const base = 10 ** Math.floor(Math.log10(bruto));
  return ([1, 2, 5].find((m) => m * base >= bruto) ?? 10) * base;
}

// Saldo de cada mes. El mes en curso lleva el bloque cuadrado del logo. Con el saldo oculto tampoco se muestran las cifras del eje.
export function GraficaSaldo({ meses, mostrarCifras }: Readonly<{ meses: Mes[]; mostrarCifras: boolean }>) {
  const { marcas, puntos } = useMemo(() => {
    const valores = meses.map((m) => Number(m.saldo));
    const max = Math.max(...valores, 1000);
    const min = Math.min(...valores, 0);
    const paso = pasoRedondo(max - min);
    const abajo = Math.floor(min / paso) * paso;
    const arriba = Math.ceil(max / paso) * paso;
    const y = (v: number) => 100 - ((v - abajo) / (arriba - abajo)) * 100;
    const cuantas = Math.round((arriba - abajo) / paso);
    return {
      marcas: Array.from({ length: cuantas + 1 }, (_, i) => ({ valor: abajo + i * paso, y: y(abajo + i * paso) })),
      puntos: valores.map((v, i) => ({ x: ((i + 0.5) / valores.length) * 100, y: y(v) })),
    };
  }, [meses]);

  const linea = puntos.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  const ultimo = puntos[puntos.length - 1];

  return (
    <div className="tp-grafica">
      <div className="tp-grafica-eje" aria-hidden="true">
        {marcas.map((m) => <span key={m.valor} style={{ top: `${m.y}%` }}>{mostrarCifras ? compacto.format(m.valor) : '•••'}</span>)}
      </div>
      <div className="tp-grafica-area">
        {marcas.map((m) => <i key={m.valor} style={{ top: `${m.y}%` }} />)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`Saldo mensual de ${meses[0].etiqueta} a ${meses[meses.length - 1].etiqueta}`}>
          <path d={`${linea} L${ultimo.x.toFixed(2)},100 L${puntos[0].x.toFixed(2)},100 Z`} className="tp-grafica-relleno" />
          <path d={linea} className="tp-grafica-linea" vectorEffect="non-scaling-stroke" />
        </svg>
        <b style={{ left: `${ultimo.x}%`, top: `${ultimo.y}%` }} />
        <div className="tp-grafica-meses">
          {meses.map((m) => <span key={m.clave} title={mostrarCifras ? `${m.etiqueta}: ${fmtCOP(m.saldo)}` : m.etiqueta}><em>{m.etiqueta}</em></span>)}
        </div>
      </div>
    </div>
  );
}
