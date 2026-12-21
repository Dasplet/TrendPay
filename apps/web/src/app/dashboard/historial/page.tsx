'use client';

import { useMemo, useState } from 'react';
import { Download, History } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { walletApi, kushkiApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { Panel, PanelHeader, StatusBadge, Table, Td, Tr, Btn, fmtDate } from '@/components/admin/ui';
import { downloadCsv } from '@/lib/exportCsv';
import { useAuthStore } from '@/store/authStore';
import { montoVisible } from '@/lib/comision';
import { coincideBusqueda, AYUDA_BUSQUEDA } from '@/lib/buscarTransacciones';

// Mismas pestañas de filtro que las transacciones del panel de administración. `clave` es lo que debe contener el tipo del movimiento.
const FILTROS = [
  { etiqueta: 'Todas', clave: '' },
  { etiqueta: 'Datáfono', clave: 'datafono' },
  { etiqueta: 'Página web', clave: 'web' },
  { etiqueta: 'Cobro QR', clave: 'cobro' },
  { etiqueta: 'Rechazados', clave: 'rechaz' },
  { etiqueta: 'Retiro', clave: 'retiro' },
  { etiqueta: 'Consigna', clave: 'consign' },
  { etiqueta: 'Envío', clave: 'envi' },
] as const;

// Periodos (hora de Colombia). Una tienda solo ve hoy y ayer.
const PERIODOS = [
  { clave: 'hoy', etiqueta: 'Hoy' },
  { clave: 'ayer', etiqueta: 'Ayer' },
  { clave: '7d', etiqueta: '7 días' },
  { clave: '30d', etiqueta: '30 días' },
  { clave: 'mes', etiqueta: 'Este mes' },
  { clave: 'mes_anterior', etiqueta: 'Mes anterior' },
  { clave: 'todo', etiqueta: 'Todo' },
] as const;

// Un QR (o PSE) rechazado no movió plata: se muestra en rojo con «Rechazado», sin signo y sin sumar al «Recibido»
const esRechazo = (tx: any) => tx.tipo === 'rechazada';
const METODOS: Record<string, string> = { breb: 'QR Bre-B', pse: 'PSE', tarjeta: 'Tarjeta', datafono: 'Cobro con datáfono', web: 'Pago web' };
const comoMovimiento = (p: any) => ({
  id: `rech-${p.id}`, tipo: 'rechazada', estado: 'rechazado', codigo: p.ticket ? '' : 'Sin ticket', ticket: p.ticket ?? null, tienda: p.tienda,
  descripcion: `${METODOS[p.metodo] ?? p.metodo} rechazado · ${p.motivo ?? 'sin pago'}`, monto_bruto: p.monto, monto_neto: 0, created_at: p.createdAt,
});
// En el CSV un rechazo va con su valor (no movió plata: el estado dice «rechazado»)
function montoCsv(t: any): number {
  if (esRechazo(t)) return Number(t.monto_bruto);
  const m = montoVisible(t);
  return m.entra ? m.monto : -m.monto;
}

const Monto = ({ tx }: Readonly<{ tx: any }>) => {
  if (esRechazo(tx)) return <span style={{ color: '#C0392B', textDecoration: 'line-through' }}>{fmtCOP(tx.monto_bruto)}</span>;
  const { entra, monto } = montoVisible(tx);
  return <span style={{ color: entra ? '#6CC998' : '#C0392B' }}>{entra ? '+' : '-'}{fmtCOP(monto)}</span>;
};

// Descripción con la tienda que hizo el movimiento (p. ej. "Cobro Bre-B por QR vía Kushki · Cool Company Pioneros"), si no la dice ya
function concepto(tx: any): string {
  const d = tx.descripcion || 'Movimiento TrendPay';
  return tx.tienda && tx.tienda !== 'Sin identificar' && !d.includes(tx.tienda) ? `${d} · ${tx.tienda}` : d;
}

export default function HistorialPage() {
  const [filtro, setFiltro] = useState<string>('Todas');
  const [busqueda, setBusqueda] = useState('');
  const [periodo, setPeriodo] = useState<string>('hoy');
  const esSede = useAuthStore((s) => !!s.user?.cuentaPadre);
  const periodos = esSede ? PERIODOS.filter((p) => p.clave === 'hoy' || p.clave === 'ayer') : PERIODOS;

  const { data, isLoading } = useQuery({
    queryKey: ['wallet-history-full', periodo],
    queryFn: () => walletApi.history({ periodo, limit: 2000 }),
    select: (res) => res.data,
    retry: false,
  });

  // Las consignaciones rechazadas del periodo (las de la tienda, o las de toda la empresa en la cuenta principal), mezcladas por fecha
  const { data: rechazos } = useQuery({
    queryKey: ['rechazos-historial', periodo],
    queryFn: () => kushkiApi.rechazos(periodo),
    select: (res) => (res.data.rechazados as any[]).map(comoMovimiento),
    retry: false,
  });
  const todos: any[] = useMemo(
    () => [...(data?.transacciones || []), ...(rechazos || [])].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
    [data, rechazos],
  );
  const tipoDe = (tx: any) => String(tx.tipo || '').toLowerCase();
  // Una pestaña solo aparece si hay movimientos de ese tipo (las consignaciones y los envíos viejos no estorban si no existen)
  const filtros = FILTROS.filter((f) => !f.clave || todos.some((tx) => tipoDe(tx).includes(f.clave)));
  const clave = FILTROS.find((f) => f.etiqueta === filtro)?.clave ?? '';

  const txs = useMemo(() => todos.filter((tx) => {
    if (clave && !tipoDe(tx).includes(clave)) return false;
    return coincideBusqueda(tx, busqueda);
  }), [todos, clave, busqueda]);

  // "Recibido" suma lo que pagaron los clientes (antes de comisión)
  const recibido = txs.filter((t) => !esRechazo(t)).map(montoVisible).filter((m) => m.entra).reduce((s, m) => s + m.monto, 0);
  // "Retirado a bancos" cuenta solo los retiros (no envíos ni reembolsos de datáfono)
  const retirado = txs.filter((t) => Number(t.monto_neto) < 0 && tipoDe(t).includes('retiro')).reduce((s, t) => s + Math.abs(Number(t.monto_neto || 0)), 0);

  function exportarCsv() {
    downloadCsv('historial', ['Referencia', 'Ticket Kushki', 'Descripción', 'Tienda', 'Monto', 'Estado', 'Fecha'],
      txs.map((t) => { return [t.codigo || '', t.ticket || '', concepto(t), t.tienda || 'Cuenta principal', montoCsv(t), t.estado || '', fmtDate(t.created_at)]; }));
  }

  return (
    <div className="tp-user-page">
      <div className="tp-kpis">
        <div className="tp-kpi"><span>Recibido</span><strong className="tp-success">{fmtCOP(recibido)}</strong><small>En el periodo y filtro elegidos</small></div>
        {!esSede && <div className="tp-kpi"><span>Retirado a bancos</span><strong className="tp-danger">{fmtCOP(retirado)}</strong><small>Solo retiros</small></div>}
      </div>

      <Panel>
        <PanelHeader
          title={`${txs.length} movimientos`}
          icon={<History size={16} />}
          actions={
            <>
              <input
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder={AYUDA_BUSQUEDA}
                aria-label="Buscar movimientos"
                style={{ background: 'rgba(var(--adm-card-rgb),.6)', border: '1px solid rgba(133,46,199,.2)', borderRadius: 8, padding: '6px 12px', fontSize: 12, color: 'var(--adm-text)', outline: 'none', width: 240, maxWidth: '100%' }}
              />
              <Btn variant="ghost" onClick={exportarCsv} disabled={txs.length === 0}><Download size={13} /> CSV</Btn>
            </>
          }
        />

        {esSede && (
          <p style={{ margin: 0, padding: '10px 16px', fontSize: 12, color: 'var(--adm-muted)', borderBottom: '1px solid rgba(133,46,199,.12)' }}>
            Aquí ves los movimientos de hoy y de ayer.
          </p>
        )}

        {/* Periodo */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '12px 16px 0' }}>
          {periodos.map((p) => (
            <Btn key={p.clave} variant={periodo === p.clave ? 'primary' : 'ghost'} onClick={() => setPeriodo(p.clave)}>{p.etiqueta}</Btn>
          ))}
        </div>

        {/* Pestañas de filtro */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '12px 16px', borderBottom: '1px solid rgba(133,46,199,.12)' }}>
          {filtros.map((f) => {
            const activo = filtro === f.etiqueta;
            return (
              <button
                key={f.etiqueta}
                onClick={() => setFiltro(f.etiqueta)}
                style={{
                  padding: '6px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', transition: 'all .15s',
                  border: activo ? '1px solid #852EC7' : '1px solid rgba(var(--adm-fg-rgb),.1)',
                  background: activo ? 'rgba(133,46,199,.2)' : 'transparent',
                  color: activo ? 'var(--adm-text)' : 'rgba(var(--adm-fg-rgb),.5)',
                }}
              >
                {f.etiqueta}
              </button>
            );
          })}
        </div>

        {isLoading ? (
          <p className="tp-empty">Cargando…</p>
        ) : txs.length === 0 ? (
          <EmptyState />
        ) : (
          <>
          <div className="tp-hist-table">
          <Table headers={['Referencia', 'Descripción', 'Estado', 'Monto', 'Fecha']}>
            {txs.map((tx) => {
              return (
                <Tr key={tx.id}>
                  <Td style={{ fontFamily: 'monospace', fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.4)' }}>{(tx.codigo || '—').slice(0, 16)}{tx.ticket && <div style={{ fontSize: 10 }}>Ticket {tx.ticket}</div>}</Td>
                  <Td style={{ fontSize: 12, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{concepto(tx)}</Td>
                  <Td><StatusBadge status={tx.estado || 'exitosa'} /></Td>
                  <Td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}><Monto tx={tx} /></Td>
                  <Td style={{ fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.4)', whiteSpace: 'nowrap' }}>{fmtDate(tx.created_at)}</Td>
                </Tr>
              );
            })}
          </Table>
          </div>
          <div className="tp-hist-cards">
            {txs.map((tx) => {
              return (
                <div key={tx.id} className="tp-hist-card" style={esRechazo(tx) ? { borderLeft: '3px solid #C0392B', background: 'rgba(192,57,43,.06)' } : undefined}>
                  <div className="tp-hist-card-top">
                    <span className="tp-hist-card-desc">{concepto(tx)}</span>
                    <strong><Monto tx={tx} /></strong>
                  </div>
                  <div className="tp-hist-card-bottom">
                    <span>{fmtDate(tx.created_at)}</span>
                    <StatusBadge status={tx.estado || 'exitosa'} />
                  </div>
                </div>
              );
            })}
          </div>
          </>
        )}
      </Panel>
    </div>
  );
}
