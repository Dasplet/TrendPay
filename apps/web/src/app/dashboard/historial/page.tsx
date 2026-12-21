'use client';

import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { walletApi, kushkiApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { fmtDate } from '@/components/admin/ui';
import { Estado, Opciones, Panel, PanelCabecera, fmtFecha } from '@/components/user/piezas';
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
const METODOS: Record<string, string> = { breb: 'QR Bre-B', pse: 'PSE', tarjeta: 'Pago con tarjeta', datafono: 'Cobro con datáfono', web: 'Pago web' };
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
  if (esRechazo(tx)) return <span className="tp-monto-rechazado">{fmtCOP(tx.monto_bruto)}</span>;
  const { entra, monto } = montoVisible(tx);
  return <span className={entra ? 'tp-success' : undefined}>{entra ? '+' : '−'}{fmtCOP(monto)}</span>;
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
        <div className="tp-kpi"><span>Recibido</span><strong>{fmtCOP(recibido)}</strong><small>En el periodo y filtro elegidos</small></div>
        {!esSede && <div className="tp-kpi"><span>Retirado a bancos</span><strong>{fmtCOP(retirado)}</strong><small>Solo retiros</small></div>}
      </div>

      <Panel>
        <PanelCabecera
          apilar
          title={`${txs.length.toLocaleString('es-CO')} ${txs.length === 1 ? 'movimiento' : 'movimientos'}`}
          sub={esSede ? 'Aquí ves los movimientos de hoy y de ayer' : undefined}
          actions={
            <>
              <input
                className="tp-buscar"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder={AYUDA_BUSQUEDA}
                aria-label="Buscar movimientos"
              />
              <button type="button" className="tp-boton-suave" onClick={exportarCsv} disabled={txs.length === 0} title="Descargar en CSV"><Download size={16} /> CSV</button>
            </>
          }
        />

        <div className="tp-filtros">
          <Opciones nombre="Periodo" opciones={[...periodos]} activa={periodo} onElegir={setPeriodo} />
          <Opciones nombre="Tipo" opciones={filtros.map((f) => ({ clave: f.etiqueta, etiqueta: f.etiqueta }))} activa={filtro} onElegir={setFiltro} />
        </div>

        {isLoading ? (
          <p className="tp-empty">Cargando…</p>
        ) : txs.length === 0 ? (
          <EmptyState />
        ) : (
          <>
          <div className="tp-hist-table">
            <table className="tp-tabla">
              <thead>
                <tr><th>Referencia</th><th>Descripción</th><th>Estado</th><th className="tp-num">Monto</th><th>Fecha</th></tr>
              </thead>
              <tbody>
                {txs.map((tx) => (
                  <tr key={tx.id}>
                    <td className="tp-ref">
                      {(tx.codigo || !tx.ticket) && <div>{(tx.codigo || '—').slice(0, 16)}</div>}
                      {tx.ticket && <div>Ticket {tx.ticket}</div>}
                    </td>
                    <td className="tp-desc" title={concepto(tx)}>{concepto(tx)}</td>
                    <td><Estado status={tx.estado || 'exitosa'} /></td>
                    <td className="tp-num"><Monto tx={tx} /></td>
                    <td className="tp-fecha">{fmtFecha(tx.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tp-hist-cards">
            {txs.map((tx) => {
              return (
                <div key={tx.id} className={`tp-hist-card ${esRechazo(tx) ? 'tp-hist-rechazo' : ''}`}>
                  <div className="tp-hist-card-top">
                    <span className="tp-hist-card-desc">{concepto(tx)}</span>
                    <strong><Monto tx={tx} /></strong>
                  </div>
                  <div className="tp-hist-card-bottom">
                    <span>{fmtFecha(tx.created_at)}</span>
                    <Estado status={tx.estado || 'exitosa'} />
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
