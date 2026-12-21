'use client';

import type { ReactNode } from 'react';
import { fmtDate } from '@/components/admin/ui';

// Piezas visuales propias de la cuenta de usuario. Los estilos están en globals.css (clases .tp-*), separados de los del panel
// de administración para poder cambiarlos sin tocarlo.

export function Panel({ children, className = '' }: Readonly<{ children: ReactNode; className?: string }>) {
  return <section className={`tp-panel ${className}`}>{children}</section>;
}

// apilar: en el celular las acciones pasan a una segunda línea a lo ancho
export function PanelCabecera({ title, sub, actions, apilar }: Readonly<{ apilar?: boolean; title: string; sub?: string; actions?: ReactNode }>) {
  return (
    <div className={`tp-panel-head tp-panel-head-acciones ${apilar ? 'tp-panel-head-apilada' : ''}`}>
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="tp-panel-acciones">{actions}</div>}
    </div>
  );
}

// Grupo de opciones de filtro (una sola activa) con su nombre al lado
export function Opciones({ nombre, opciones, activa, onElegir }: Readonly<{ nombre: string; opciones: { clave: string; etiqueta: string }[]; activa: string; onElegir: (clave: string) => void }>) {
  return (
    <div className="tp-opciones" role="group" aria-label={nombre}>
      <span>{nombre}</span>
      <div>
        {opciones.map((o) => (
          <button key={o.clave} type="button" aria-pressed={activa === o.clave} onClick={() => onElegir(o.clave)}>{o.etiqueta}</button>
        ))}
      </div>
    </div>
  );
}

const ESTADOS: Record<string, { texto: string; tono: 'bien' | 'espera' | 'mal' }> = {
  exitosa: { texto: 'Exitosa', tono: 'bien' },
  completado: { texto: 'Completado', tono: 'bien' },
  completada: { texto: 'Completada', tono: 'bien' },
  procesado: { texto: 'Procesado', tono: 'bien' },
  pagado: { texto: 'Pagado', tono: 'bien' },
  aprobado: { texto: 'Aprobado', tono: 'bien' },
  pendiente: { texto: 'Pendiente', tono: 'espera' },
  en_proceso: { texto: 'En proceso', tono: 'espera' },
  en_revision: { texto: 'En revisión', tono: 'espera' },
  rechazada: { texto: 'Rechazada', tono: 'mal' },
  rechazado: { texto: 'Rechazado', tono: 'mal' },
};

export function Estado({ status }: Readonly<{ status: string }>) {
  const e = ESTADOS[status?.toLowerCase()] ?? { texto: status, tono: 'neutro' };
  return <span className={`tp-estado tp-estado-${e.tono}`}>{e.texto}</span>;
}

// «21-dic-2026 | 17:42» (formato del CSV y del admin) se lee en pantalla como «21 dic 2026, 17:42»
export function fmtFecha(fecha: string) {
  return fmtDate(fecha).replaceAll('-', ' ').replace(' | ', ', ');
}
