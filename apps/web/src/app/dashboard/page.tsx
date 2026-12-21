'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Building2, Eye, EyeOff, History, QrCode, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useAuthStore } from '@/store/authStore';
import { walletApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { GraficaSaldo } from '@/components/user/GraficaSaldo';
import { Panel, PanelCabecera, fmtFecha } from '@/components/user/piezas';
import { puede, type Permiso } from '@/lib/permisos';
import { montoVisible } from '@/lib/comision';

export default function DashboardPage() {
  const user = useAuthStore((s) => s.user);
  const [showBalance, setShowBalance] = useState(true);
  const verSaldo = puede(user, 'verSaldo');

  const { data: mensual } = useQuery({
    queryKey: ['wallet-saldo-mensual', user?.id],
    queryFn: () => walletApi.saldoMensual(6),
    select: (res) => res.data,
    enabled: !!user && verSaldo,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const { data: history } = useQuery({
    queryKey: ['wallet-history-home'],
    queryFn: () => walletApi.history({ limit: 6 }),
    select: (res) => res.data,
    retry: false,
  });

  const txs: any[] = history?.transacciones || [];

  // Totales y gráfica reales del mes (se refrescan solos cada 30 s y al volver a la pestaña).
  const mesActual = mensual?.mesActual;
  const received = Number(mesActual?.recibido ?? 0);
  const withdrawn = Number(mesActual?.retirado ?? 0);

  const meses: { clave: string; etiqueta: string; saldo: number }[] = mensual?.meses || [];
  const variacion: number | null = typeof mensual?.variacionPct === 'number' ? mensual.variacionPct : null;

  const allActions: { label: string; icon: React.ReactNode; href: string; principal?: boolean; permiso?: Permiso }[] = [
    { label: 'Mis ventas', icon: <BarChart3 size={18} />, href: '/dashboard/ventas', permiso: 'recargar' },
    { label: 'Cobrar QR', icon: <QrCode size={18} />, href: '/dashboard/cobrar-qr', principal: true, permiso: 'recargar' },
    { label: 'Retirar', icon: <Building2 size={18} />, href: '/dashboard/retirar-banco', permiso: 'retirar' },
    { label: 'Historial', icon: <History size={18} />, href: '/dashboard/historial' },
    { label: 'Mis bancos', icon: <Building2 size={18} />, href: '/dashboard/bancos', permiso: 'retirar' },
    { label: 'Seguridad', icon: <ShieldCheck size={18} />, href: '/dashboard/seguridad' },
  ];
  const actions = allActions.filter((a) => (!a.permiso || puede(user, a.permiso)) && !(a.href === '/dashboard/seguridad' && user?.cuentaPadre));

  return (
    <div className="tp-user-page">
      {/* Cifras */}
      <div className="tp-kpis tp-kpis-inicio">
        <div className="tp-kpi">
          <span>
            {user?.cuentaPadre ? `Saldo de ${user.cuentaPadre.nombre}` : 'Saldo disponible'}
            {verSaldo && (
              <button onClick={() => setShowBalance((v) => !v)} className="tp-eye-button" aria-label={showBalance ? 'Ocultar saldo' : 'Mostrar saldo'}>
                {showBalance ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            )}
          </span>
          <strong>{verSaldo && showBalance ? fmtCOP(user?.saldo) : '••••••'}</strong>
          <small>
            {!verSaldo
              ? 'Esta cuenta no tiene permiso para ver el saldo'
              : variacion !== null
                ? <><span className={variacion < 0 ? 'tp-danger' : 'tp-success'}>{variacion > 0 ? '+' : ''}{variacion.toLocaleString('es-CO')}%</span> frente al mes pasado</>
                : 'Disponible ahora'}
          </small>
        </div>
        <div className="tp-kpi">
          <span>Recibido este mes</span>
          <strong>{verSaldo ? fmtCOP(received) : '••••••'}</strong>
          <small>{verSaldo ? `${mesActual?.movimientos ?? 0} movimientos` : 'Sin permiso para ver saldos'}</small>
        </div>
        {/* Los retiros de la empresa no se muestran en las tiendas */}
        {!user?.cuentaPadre && (
          <div className="tp-kpi">
            <span>Retirado este mes</span>
            <strong>{verSaldo ? fmtCOP(withdrawn) : '••••••'}</strong>
            <small>{verSaldo ? 'Retiros a bancos' : 'Sin permiso para ver saldos'}</small>
          </div>
        )}
      </div>

      {/* Accesos */}
      <section>
        <h2 className="tp-titulo-seccion">Accesos</h2>
        <div className="tp-action-grid">
          {actions.map((a) => (
            <Link key={a.label} href={a.href} className={`tp-action-card ${a.principal ? 'tp-action-principal' : ''}`}>
              {a.icon}
              <span>{a.label}</span>
            </Link>
          ))}
        </div>
      </section>

      <div className="tp-grid">
        {/* Gráfica */}
        <Panel className="tp-panel-grafica">
          <PanelCabecera title="Saldo mensual" sub={verSaldo && meses.length > 0 ? `Últimos ${meses.length} meses` : undefined} />
          {!verSaldo ? (
            <p className="tp-empty">Esta cuenta no tiene permiso para ver el saldo</p>
          ) : meses.length === 0 ? (
            <p className="tp-empty">Cargando…</p>
          ) : (
            <GraficaSaldo meses={meses} mostrarCifras={showBalance} />
          )}
        </Panel>

        {/* Últimos movimientos */}
        <Panel>
          <PanelCabecera title="Últimos movimientos" actions={<Link href="/dashboard/historial" className="tp-enlace">Ver todo</Link>} />
          {txs.length === 0 ? (
            <EmptyState />
          ) : (
            <ul className="tp-movs">
              {txs.slice(0, 6).map((t) => {
                const { entra, monto } = montoVisible(t);
                return (
                  <li key={t.id}>
                    <div>
                      <span>{t.descripcion || 'Movimiento TrendPay'}</span>
                      <small>{fmtFecha(t.created_at)}</small>
                    </div>
                    <strong className={entra ? 'tp-success' : undefined}>{entra ? '+' : '−'}{fmtCOP(monto)}</strong>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
