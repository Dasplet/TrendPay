'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';

// Piezas del panel de administración. Los estilos están en globals.css: las clases .adm-* son solo del panel y las .tp-*
// se comparten con la cuenta de usuario.

// ── Cifra destacada ──
export function Cifra({ label, value, nota, tono }: Readonly<{ label: string; value: string; nota?: ReactNode; tono?: 'bien' | 'mal' }>) {
  return (
    <div className="tp-kpi">
      <span>{label}</span>
      <strong className={tono === 'bien' ? 'tp-success' : tono === 'mal' ? 'tp-danger' : undefined}>{value}</strong>
      {nota && <small>{nota}</small>}
    </div>
  );
}

// ── Franja de cifras secundarias ──
export function Franja({ items, dentro }: Readonly<{ items: { label: string; value: string; nota?: string; tono?: 'bien' | 'mal' }[]; dentro?: boolean }>) {
  return (
    <dl className={`adm-franja ${dentro ? 'adm-franja-dentro' : ''}`}>
      {items.map((it) => (
        <div key={it.label}>
          <dt>{it.label}</dt>
          <dd className={it.tono === 'bien' ? 'tp-success' : it.tono === 'mal' ? 'tp-danger' : undefined}>{it.value}</dd>
          {it.nota && <dd>{it.nota}</dd>}
        </div>
      ))}
    </dl>
  );
}

// ── Panel ──
export function Panel({ children, style }: Readonly<{ children: ReactNode; style?: CSSProperties }>) {
  return <section className="tp-panel" style={style}>{children}</section>;
}

// ── Encabezado de panel ──
export function PanelHeader({ title, sub, actions }: Readonly<{ title: string; sub?: ReactNode; actions?: ReactNode }>) {
  return (
    <div className="tp-ph adm-ph">
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="tp-ph-actions">{actions}</div>}
    </div>
  );
}

// ── Tabla ── numericas: nombres de las columnas de cifras, que se alinean a la derecha
export function Table({ headers, children, empty, numericas = [] }: Readonly<{ headers: string[]; children: ReactNode; empty?: string; numericas?: string[] }>) {
  // Cada celda guarda el nombre de su columna: en el celular la tabla se muestra como tarjetas "Columna: valor"
  const tablaRef = useRef<HTMLTableElement>(null);
  useEffect(() => {
    tablaRef.current?.querySelectorAll('tbody tr').forEach((fila) => {
      let col = 0;
      Array.from(fila.children).forEach((celda) => {
        const td = celda as HTMLTableCellElement;
        const nombre = headers[col] ?? '';
        if (td.colSpan > 1) td.setAttribute('data-ancha', '');
        else {
          td.setAttribute('data-label', nombre);
          td.toggleAttribute('data-num', numericas.includes(nombre));
        }
        col += td.colSpan || 1;
      });
    });
  });
  const sinFilas = Array.isArray(children) && children.length === 0;
  return (
    <div className="adm-table-wrap">
      <table ref={tablaRef} className="adm-table">
        <thead>
          <tr>
            {headers.map((h) => <th key={h} data-num={numericas.includes(h) ? '' : undefined}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {children}
          {empty && sinFilas && <tr><td colSpan={headers.length} className="adm-vacio">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function Tr({ children, className = '' }: Readonly<{ children: ReactNode; className?: string }>) {
  return <tr className={className || undefined}>{children}</tr>;
}

export function Td({ children, style, colSpan, className }: Readonly<{ children: ReactNode; style?: CSSProperties; colSpan?: number; className?: string }>) {
  return <td colSpan={colSpan} className={className} style={style}><div>{children}</div></td>;
}

// ── Estados: un punto de color y el texto. El rojo queda para lo rechazado o bloqueado ──
export type Tono = 'bien' | 'espera' | 'mal' | 'neutro';

export function Etiqueta({ children, tono = 'neutro' }: Readonly<{ children: ReactNode; tono?: Tono }>) {
  return <span className={`tp-estado tp-estado-${tono}`}>{children}</span>;
}

const ESTADOS: Record<string, [string, Tono]> = {
  exitosa: ['Exitosa', 'bien'],
  pendiente: ['Pendiente', 'espera'],
  procesado: ['Procesado', 'bien'],
  en_proceso: ['En proceso', 'espera'],
  rechazada: ['Rechazada', 'mal'],
  completado: ['Completado', 'bien'],
  rechazado: ['Rechazado', 'mal'],
  pagado: ['Pagado', 'bien'],
  activo: ['Activo', 'bien'],
  bloqueado: ['Bloqueado', 'mal'],
  invitada: ['Invitada', 'neutro'],
  en_revision: ['En revisión', 'espera'],
  requiere_correccion: ['Con correcciones', 'espera'],
  aprobada: ['Docs aprobados', 'bien'],
  completada: ['Completada', 'bien'],
  enviado: ['Enviado', 'espera'],
  firmado: ['Firmado', 'espera'],
  ninguno: ['Sin contrato', 'neutro'],
  aprobado: ['Aprobado', 'bien'],
};

export function StatusBadge({ status }: Readonly<{ status: string }>) {
  const [texto, tono] = ESTADOS[status?.toLowerCase()] ?? [status, 'neutro' as Tono];
  return <Etiqueta tono={tono}>{texto}</Etiqueta>;
}

export function KycBadge({ nivel }: Readonly<{ nivel: number }>) {
  return <span className="adm-suave adm-nowrap">Nivel {nivel}</span>;
}

// ── Iniciales ──
export function Avatar({ name, size = 36 }: Readonly<{ name: string; size?: number }>) {
  const initials = name.split(' ').slice(0, 2).map((w: string) => w[0] || '').join('').toUpperCase();
  return <div className="tp-avatar" style={{ width: size, height: size, fontSize: size > 40 ? 16 : 12 }}>{initials}</div>;
}

// ── Botón ──
export function Btn({ children, onClick, variant = 'default', disabled, style, title }:
  Readonly<{ children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'danger' | 'ghost'; disabled?: boolean; style?: CSSProperties; title?: string }>) {
  return <button type="button" className={`adm-btn adm-btn-${variant}`} onClick={onClick} disabled={disabled} title={title} style={style}>{children}</button>;
}

// ── Filtros: una sola opción activa ──
export function Filtros({ nombre, opciones, activa, onElegir }: Readonly<{ nombre: string; opciones: readonly { clave: string; etiqueta: string }[]; activa: string; onElegir: (clave: string) => void }>) {
  return (
    <div className="tp-opciones" role="group" aria-label={nombre}>
      <div>
        {opciones.map((o) => <button key={o.clave} type="button" aria-pressed={activa === o.clave} onClick={() => onElegir(o.clave)}>{o.etiqueta}</button>)}
      </div>
    </div>
  );
}

// ── Ventana ──
export function Modal({ open, onClose, title, children, wide }: Readonly<{ open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }>) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    // MDN's own recommended pattern for closing a native <dialog> on backdrop
    // click (e.target === dialog) — the linter doesn't special-case <dialog>
    // as interactive, but Escape/focus-trap are handled natively.
    <dialog // NOSONAR
      ref={dialogRef}
      className={`adm-dialog ${wide ? 'adm-dialog-ancha' : ''}`}
      aria-label={title}
      onClose={onClose}
      onClick={e => { if (e.target === dialogRef.current) onClose(); }}
    >
      <div className="adm-dialog-head">
        <h2>{title}</h2>
        <button type="button" className="tp-panel-close adm-dialog-cerrar" onClick={onClose} aria-label="Cerrar"><X size={16} strokeWidth={1.5} /></button>
      </div>
      {children}
    </dialog>
  );
}

// ── Campos ──
export function Input({ label, id, ...props }: Readonly<{ label?: string } & React.InputHTMLAttributes<HTMLInputElement>>) {
  const generatedId = useId();
  const inputId = id || generatedId;
  return (
    <div className="adm-campo">
      {label && <label htmlFor={inputId}>{label}</label>}
      <input id={inputId} {...props} />
    </div>
  );
}

export function Select({ label, children, id, ...props }: Readonly<{ label?: string; children: ReactNode } & React.SelectHTMLAttributes<HTMLSelectElement>>) {
  const generatedId = useId();
  const selectId = id || generatedId;
  return (
    <div className="adm-campo">
      {label && <label htmlFor={selectId}>{label}</label>}
      <select id={selectId} {...props}>{children}</select>
    </div>
  );
}

// ── Format currency ──
export function fmt(n: number | string) {
  return new Intl.NumberFormat('es-CO', { style:'currency', currency:'COP', minimumFractionDigits:0 }).format(Number(n)||0);
}

// ── Fecha para los CSV ──
export function fmtDate(d: string) {
  if (!d) return '—';
  const dt = new Date(d);
  const m = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  return `${String(dt.getDate()).padStart(2,'0')}-${m[dt.getMonth()]}-${dt.getFullYear()} | ${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
}

// ── La misma fecha para leer en pantalla: «21 dic 2026, 17:42» ──
export function fmtFecha(d: string) {
  return fmtDate(d).replaceAll('-', ' ').replace(' | ', ', ');
}
