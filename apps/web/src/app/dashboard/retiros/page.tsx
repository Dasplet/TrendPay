'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { withdrawalsApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { fmtDate } from '@/components/admin/ui';
import { Estado, Opciones, Panel, PanelCabecera, fmtFecha } from '@/components/user/piezas';
import { downloadCsv } from '@/lib/exportCsv';

// Historial de retiros a bancos de la empresa (los de la cuenta principal y los de sus tiendas), con filtro por periodo
const PERIODOS = [
  { clave: 'hoy', etiqueta: 'Hoy' },
  { clave: 'ayer', etiqueta: 'Ayer' },
  { clave: '7d', etiqueta: '7 días' },
  { clave: '30d', etiqueta: '30 días' },
  { clave: 'mes', etiqueta: 'Este mes' },
  { clave: 'mes_anterior', etiqueta: 'Mes anterior' },
  { clave: 'todo', etiqueta: 'Todo' },
] as const;

interface Retiro {
  id: string; banco_nombre: string; tipo_cuenta: string; nombre_titular: string; numero_cuenta_masked?: string;
  monto: number; monto_neto: number; concepto?: string | null; status: string; motivo?: string | null; usuario_nombre?: string; created_at: string; aprobado_at?: string | null;
}

export default function MisRetirosPage() {
  const [periodo, setPeriodo] = useState<string>('30d');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['mis-retiros', periodo],
    queryFn: () => withdrawalsApi.history(periodo).then((r) => r.data.retiros as Retiro[]),
    refetchInterval: 60_000,
  });
  const retiros = data ?? [];
  const enviados = retiros.filter((r) => r.status === 'procesado');
  const enCurso = retiros.filter((r) => r.status === 'pendiente' || r.status === 'en_proceso');
  const suma = (l: Retiro[]) => l.reduce((s, r) => s + r.monto, 0);
  const estado = (s: string) => (s === 'procesado' ? 'exitosa' : s);

  function exportarCsv() {
    downloadCsv('retiros', ['Fecha', 'Banco', 'Tipo de cuenta', 'Cuenta', 'Titular', 'Concepto', 'Monto', 'Estado', 'Motivo'],
      retiros.map((r) => [fmtDate(r.created_at), r.banco_nombre, r.tipo_cuenta, r.numero_cuenta_masked ?? '', r.nombre_titular, r.concepto ?? '', r.monto, r.status, r.motivo ?? '']));
  }

  return (
    <div className="tp-user-page">
      <div className="tp-barra">
        <Opciones nombre="Periodo" opciones={[...PERIODOS]} activa={periodo} onElegir={setPeriodo} />
      </div>

      <div className="tp-kpis">
        <div className="tp-kpi"><span>Retirado a bancos</span><strong>{fmtCOP(suma(enviados))}</strong><small>{enviados.length} {enviados.length === 1 ? 'retiro enviado' : 'retiros enviados'}</small></div>
        <div className="tp-kpi"><span>En curso</span><strong>{fmtCOP(suma(enCurso))}</strong><small>{enCurso.length} {enCurso.length === 1 ? 'pendiente' : 'pendientes'} o en proceso</small></div>
      </div>

      <Panel>
        <PanelCabecera
          title={`${retiros.length} ${retiros.length === 1 ? 'retiro' : 'retiros'}`}
          actions={<button type="button" className="tp-boton-suave" onClick={exportarCsv} disabled={retiros.length === 0} title="Descargar en CSV"><Download size={16} /> CSV</button>}
        />
        {isError && <p className="tp-danger" style={{ fontSize: 14, padding: '0 20px' }}>No se pudieron cargar los retiros</p>}
        {isLoading ? (
          <p className="tp-empty">Cargando…</p>
        ) : retiros.length === 0 ? (
          <EmptyState title="No hay retiros en este periodo" />
        ) : (
          <>
            <div className="tp-desktop-table tp-tabla-ancha">
              <table className="tp-tabla">
                <thead><tr><th>Fecha</th><th>Banco</th><th>Cuenta</th><th>Titular</th><th>Concepto</th><th className="tp-num">Monto</th><th>Estado</th></tr></thead>
                <tbody>
                  {retiros.map((r) => (
                    <tr key={r.id}>
                      <td className="tp-fecha">{fmtFecha(r.created_at)}</td>
                      <td>{r.banco_nombre}</td>
                      <td className="tp-secundario">{r.tipo_cuenta} {r.numero_cuenta_masked ?? ''}</td>
                      <td>{r.nombre_titular}</td>
                      <td style={{ maxWidth: 240, overflowWrap: 'anywhere' }}>{r.concepto || '—'}</td>
                      <td className="tp-num">{fmtCOP(r.monto)}</td>
                      <td>
                        <Estado status={estado(r.status)} />
                        {r.status === 'rechazado' && r.motivo && <div className="tp-motivo">{r.motivo}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="tp-mobile-cards">
              {retiros.map((r) => (
                <div key={`m-${r.id}`} className="tp-hist-card">
                  <div className="tp-hist-card-top">
                    <span className="tp-hist-card-desc">{r.banco_nombre} · {r.numero_cuenta_masked ?? ''}</span>
                    <strong>{fmtCOP(r.monto)}</strong>
                  </div>
                  <div className="tp-hist-card-bottom">
                    <span>{fmtFecha(r.created_at)}</span>
                    <Estado status={estado(r.status)} />
                  </div>
                  {r.concepto && <div className="tp-hist-card-bottom"><span>{r.concepto}</span></div>}
                  {r.status === 'rechazado' && r.motivo && <div className="tp-hist-card-bottom"><span>{r.motivo}</span></div>}
                </div>
              ))}
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
