'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import type { Permiso } from '@/lib/permisos';
import {
  ArrowRight,
  Banknote,
  BarChart3,
  Ban,
  Building2,
  Camera,
  Check,
  ChevronRight,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  History,
  Home,
  Lock,
  LogOut,
  Mail,
  QrCode,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { User } from '@/store/authStore';
import { banksApi } from '@/lib/api';
import { Logo } from '@/components/Logo';

export function fmtCOP(value?: number | string | null) {
  const n = Number(value || 0);
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number.isFinite(n) ? n : 0);
}

export function compactCOP(value?: number | string | null) {
  return fmtCOP(value).replace('COP', '').trim();
}

export function firstName(user?: User | null) {
  return user?.nombre?.split(' ')?.[0] || 'Usuario';
}

export function initials(user?: User | null) {
  const name = user?.nombre || 'Usuario';
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();
}

export function maskPhone(phone?: string | null) {
  const clean = String(phone || '3001234567').replaceAll(/\D/g, '');
  if (clean.length < 4) return '300****678';
  return `${clean.slice(0, 3)}****${clean.slice(-2)}`;
}

export function BrandLogo({ compact = false }: Readonly<{ compact?: boolean }>) {
  return (
    <div className="tp-logo">
      <Logo height={compact ? 26 : 32} />
    </div>
  );
}

export function UserAvatar({ user, size = 'md' }: Readonly<{ user?: User | null; size?: 'sm' | 'md' | 'lg' }>) {
  const avatar = user?.avatarDataUrl;
  return (
    <div className={`tp-avatar tp-avatar-${size} ${avatar ? 'has-image' : ''}`}>
      {avatar ? <img src={avatar} alt={user?.nombre ? `Foto de ${user.nombre}` : 'Foto de perfil'} /> : initials(user)}
    </div>
  );
}

export function StatusPill({ children, tone = 'success' }: Readonly<{ children: ReactNode; tone?: 'success' | 'purple' | 'danger' | 'muted' }>) {
  return <span className={`tp-pill tp-pill-${tone}`}>{children}</span>;
}

export function ThemeButton({
  children,
  disabled,
  onClick,
  href,
  tone = 'primary',
  type = 'button',
}: Readonly<{
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  href?: string;
  tone?: 'primary' | 'secondary' | 'danger' | 'ghost';
  type?: 'button' | 'submit';
}>) {
  const className = `tp-button tp-button-${tone}`;
  if (href) {
    return (
      <Link className={className} href={href} aria-disabled={disabled}>
        {children}
      </Link>
    );
  }
  return (
    <button type={type} className={className} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function OperationCard({
  icon,
  title,
  description,
  href,
  accent = 'purple',
  selected,
  onClick,
  disabled,
}: Readonly<{
  icon: ReactNode;
  title: string;
  description: string;
  href?: string;
  accent?: 'purple' | 'green' | 'pink' | 'red' | 'blue';
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
}>) {
  const body = (
    <>
      <span className={`tp-op-icon tp-op-${accent}`}>{icon}</span>
      <span className="tp-op-copy">
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      <ChevronRight size={18} className="tp-op-chevron" />
    </>
  );
  if (href) {
    return (
      <Link href={href} className={`tp-op-card ${selected ? 'is-selected' : ''}`}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" className={`tp-op-card ${selected ? 'is-selected' : ''}`} onClick={onClick} disabled={disabled} aria-disabled={disabled} style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
      {body}
    </button>
  );
}

// Contenedor de las pantallas de operación (cobrar, retirar, vincular banco, seguridad…): un panel con título, igual que los del administrador.
// El botón de cerrar vuelve al inicio.
export function UserModal({ title, subtitle, children }: Readonly<{ title: string; subtitle?: string; children: ReactNode; size?: 'sm' | 'md' | 'lg' /* ya no cambia nada: ocupa todo el ancho */ }>) {
  const router = useRouter();
  return (
    <div className="tp-user-page">
      <div className="tp-panel-page">
        <section className="tp-panel">
          <div className="tp-panel-head">
            <div>
              <h2>{title}</h2>
              {subtitle && <p>{subtitle}</p>}
            </div>
            <button className="tp-panel-close" onClick={() => router.push('/dashboard')} aria-label="Cerrar">
              <X size={16} />
            </button>
          </div>
          <div className="tp-panel-body">{children}</div>
        </section>
      </div>
    </div>
  );
}

export function AmountPicker({ value, setValue, options = [10000, 20000, 50000, 100000] }: Readonly<{ value: number; setValue: (n: number) => void; options?: number[] }>) {
  // Además de los montos rápidos se puede escribir cualquier otro monto (solo dígitos)
  const [otro, setOtro] = useState('');
  return (
    <div className="tp-amount-block">
      <span>Monto (COP)</span>
      <strong>{value > 0 ? compactCOP(value) : '0'}</strong>
      <div className="tp-amount-pills">
        {options.map((opt) => (
          <button key={opt} type="button" onClick={() => { setOtro(''); setValue(opt); }} className={value === opt && !otro ? 'active' : ''}>
            {compactCOP(opt)}
          </button>
        ))}
      </div>
      <input
        className="tp-amount-custom"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="Otro monto (solo números)"
        aria-label="Otro monto en pesos"
        value={otro ? Number(otro).toLocaleString('es-CO') : ''}
        onChange={(e) => {
          const digitos = e.target.value.replaceAll(/\D/g, '').slice(0, 10).replace(/^0+/, '');
          setOtro(digitos);
          setValue(Number(digitos) || 0);
        }}
      />
    </div>
  );
}

export function useBanksList() {
  return useQuery({
    queryKey: ['banks-list'],
    queryFn: () => banksApi.list(),
    select: (res) => res.data.bancos || [],
  });
}

// Logos que están en .jpg: se piden directo con esa extensión para no provocar un 404 (y un recuadro vacío) antes de encontrarlos
const BANK_LOGOS_JPG = new Set(['bbva', 'davivienda', 'av-villas']);

function BankLogo({ id, nombre }: Readonly<{ id: string; nombre: string }>) {
  const extensiones = BANK_LOGOS_JPG.has(id) ? ['jpg', 'png'] : ['png', 'jpg'];
  const [attempt, setAttempt] = useState(0);
  if (attempt >= extensiones.length) {
    return <span className="tp-bank-tile-fallback">{nombre.slice(0, 2).toUpperCase()}</span>;
  }
  return (
    <img
      src={`/bancos/${id}.${extensiones[attempt]}`}
      alt={nombre}
      onError={() => setAttempt((a) => a + 1)}
    />
  );
}

export function BankAccountFields({
  bancos,
  label = 'Banco',
  bancoId,
  setBancoId,
  tipoCuenta,
  setTipoCuenta,
  numeroCuenta,
  setNumeroCuenta,
  nombreTitular,
  setNombreTitular,
  cedulaTitular,
  setCedulaTitular,
}: Readonly<{
  bancos: any[];
  label?: string;
  bancoId: string;
  setBancoId: (id: string) => void;
  tipoCuenta: string;
  setTipoCuenta: (v: string) => void;
  numeroCuenta: string;
  setNumeroCuenta: (v: string) => void;
  nombreTitular: string;
  setNombreTitular: (v: string) => void;
  cedulaTitular: string;
  setCedulaTitular: (v: string) => void;
}>) {
  return (
    <>
      <p className="tp-modal-label">{label}</p>
      <div className="tp-bank-grid">
        {bancos.map((b: any) => (
          <button
            key={b.id}
            type="button"
            onClick={() => setBancoId(b.id)}
            className={`tp-bank-tile ${bancoId === b.id ? 'selected' : ''}`}
            title={b.nombre}
          >
            <BankLogo id={b.id} nombre={b.nombre} />
            {b.nuevo && <span className="tp-bank-tile-badge">Nuevo</span>}
          </button>
        ))}
      </div>
      {bancoId && (
        <p className="tp-bank-selected-name">{bancos.find((b: any) => b.id === bancoId)?.nombre}</p>
      )}

      <div className="tp-campos">
      <label className="tp-form-field">
        <span>Tipo de cuenta</span>
        <select value={tipoCuenta} onChange={(e) => setTipoCuenta(e.target.value)}>
          <option value="ahorros">Ahorros</option>
          <option value="corriente">Corriente</option>
        </select>
      </label>
      <label className="tp-form-field">
        <span>Número de cuenta</span>
        <input value={numeroCuenta} onChange={(e) => setNumeroCuenta(e.target.value.replaceAll(/\D/g, ''))} placeholder="Ej. 04512345678" inputMode="numeric" />
      </label>
      <label className="tp-form-field">
        <span>Nombre del titular</span>
        <input value={nombreTitular} onChange={(e) => setNombreTitular(e.target.value)} placeholder="Nombre completo" />
      </label>
      <label className="tp-form-field">
        <span>Cédula del titular</span>
        <input value={cedulaTitular} onChange={(e) => setCedulaTitular(e.target.value.replaceAll(/\D/g, ''))} placeholder="Ej. 1023456789" inputMode="numeric" />
      </label>
      </div>
    </>
  );
}

export function InfoDestination({ saldo, label = 'Destino: Tu billetera virtual', description = 'El dinero llega a tu saldo · No a un banco' }: Readonly<{ saldo?: number; label?: string; description?: string }>) {
  return (
    <div className="tp-info-dest">
      <div className="tp-info-icon"><Wallet size={22} /></div>
      <div>
        <strong>{label}</strong>
        <p>{description}</p>
        {typeof saldo === 'number' && <small>Saldo actual: {fmtCOP(saldo)}</small>}
      </div>
    </div>
  );
}

export function RealQr({ value, size = 220 }: Readonly<{ value: string; size?: number }>) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!value) { setDataUrl(null); return; }
    let cancelled = false;
    QRCode.toDataURL(value, { width: size, margin: 1, color: { dark: '#1a0840', light: '#ffffff' } })
      .then((url) => { if (!cancelled) setDataUrl(url); })
      .catch(() => { if (!cancelled) setDataUrl(null); });
    return () => { cancelled = true; };
  }, [value, size]);

  return (
    <div className="tp-qr-box">
      {dataUrl ? (
        <img src={dataUrl} width={size} height={size} alt="Código QR para pagar" style={{ borderRadius: 12, display: 'block', margin: '0 auto' }} />
      ) : (
        // Mientras se genera el QR real se muestra un recuadro vacío, nunca un QR de relleno
        <div className="tp-fake-qr" aria-label="Generando el código QR" style={{ width: size, height: size, margin: '0 auto' }} />
      )}
    </div>
  );
}

export function EmptyState({ title = 'Sin movimientos', icon = <History size={24} strokeWidth={1.5} /> }: Readonly<{ title?: string; icon?: ReactNode }>) {
  return (
    <div className="tp-empty">
      <div>{icon}</div>
      <p>{title}</p>
    </div>
  );
}

// soloConDatafonos: el enlace aparece únicamente si la cuenta tiene datáfonos asignados
// soloTienda: solo en las cuentas hijas (sucursales), no en la cuenta principal
export const userMenu: { section: string; items: { href: string; label: string; icon: React.ReactNode; permiso?: Permiso; soloConDatafonos?: boolean; soloPrincipal?: boolean; soloTienda?: boolean }[] }[] = [
  { section: 'Principal', items: [
    { href: '/dashboard', label: 'Inicio', icon: <Home size={15} /> },
    { href: '/dashboard/historial', label: 'Historial', icon: <History size={15} /> },
  ]},
  { section: 'Operaciones', items: [
    { href: '/dashboard/cobrar-qr', label: 'Cobrar QR', icon: <QrCode size={15} />, permiso: 'recargar' },
    { href: '/dashboard/ventas', label: 'Mis ventas', icon: <BarChart3 size={15} />, permiso: 'recargar' },
    { href: '/dashboard/rechazos', label: 'Rechazos', icon: <Ban size={15} /> },
    { href: '/dashboard/retirar-banco', label: 'Retirar a banco', icon: <Building2 size={15} />, permiso: 'retirar' },
    { href: '/dashboard/retiros', label: 'Mis retiros', icon: <Banknote size={15} />, permiso: 'retirar', soloPrincipal: true },
    { href: '/dashboard/comisiones', label: 'Comisiones del mes', icon: <BarChart3 size={15} />, soloPrincipal: true },
  ]},
  { section: 'Cuenta', items: [
    { href: '/dashboard/perfil', label: 'Mi perfil', icon: <UserIcon /> },
    { href: '/dashboard/seguridad', label: 'Seguridad', icon: <Lock size={15} />, soloPrincipal: true },
    { href: '/dashboard/bancos', label: 'Mis bancos', icon: <CreditCard size={15} />, permiso: 'retirar' },
  ]},
];

function UserIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 21a8 8 0 0 0-16 0" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

export const icons = { ArrowRight, Banknote, Building2, Camera, Check, CreditCard, Download, Eye, EyeOff, History, Home, Lock, LogOut, Mail, QrCode, Search, Send, ShieldCheck, Smartphone, Users, Wallet, X };
