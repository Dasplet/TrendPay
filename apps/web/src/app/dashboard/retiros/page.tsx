'use client';

import { useState } from 'react';
import { Banknote, Download } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { withdrawalsApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { Panel, PanelHeader, StatusBadge, Table, Td, Tr, Btn, fmtDate } from '@/components/admin/ui';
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
  monto: number; monto_neto: number; status: string; motivo?: string | null; usuario_nombre?: string; created_at: string; aprobado_at?: string | null;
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
    downloadCsv('retiros', ['Fecha', 'Banco', 'Tipo de cuenta', 'Cuenta', 'Titular', 'Monto', 'Estado', 'Motivo'],
      retiros.map((r) => [fmtDate(r.created_at), r.banco_nombre, r.tipo_cuenta, r.numero_cuenta_masked ?? '', r.nombre_titular, r.monto, r.status, r.motivo ?? '']));
  }

  return (
    <div className="tp-user-page">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {PERIODOS.map((p) => (
          <Btn key={p.clave} variant={periodo === p.clave ? 'primary' : 'ghost'} onClick={() => setPeriodo(p.clave)}>{p.etiqueta}</Btn>
        ))}
      </div>

      <div className="tp-kpis">
        <div className="tp-kpi"><span>Retirado a bancos</span><strong className="tp-danger">{fmtCOP(suma(enviados))}</strong><small>{enviados.length} {enviados.length === 1 ? 'retiro enviado' : 'retiros enviados'}</small></div>
        <div className="tp-kpi"><span>En curso</span><strong>{fmtCOP(suma(enCurso))}</strong><small>{enCurso.length} pendientes o en proceso</small></div>
      </div>

      <Panel>
        <PanelHeader
          title={`${retiros.length} retiros`}
          icon={<Banknote size={16} />}
          actions={<Btn variant="ghost" onClick={exportarCsv} disabled={retiros.length === 0}><Download size={13} /> CSV</Btn>}
        />
        {isError && <p className="tp-danger" style={{ fontSize: 13, padding: '0 16px' }}>No se pudieron cargar los retiros.</p>}
        {isLoading ? (
          <p className="tp-empty">Cargando…</p>
        ) : retiros.length === 0 ? (
          <EmptyState title="No hay retiros en este periodo" />
        ) : (
          <>
            <div className="tp-desktop-table">
              <Table headers={['Fecha', 'Banco', 'Cuenta', 'Titular', 'Monto', 'Estado']}>
                {retiros.map((r) => (
                  <Tr key={r.id}>
                    <Td style={{ fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.45)', whiteSpace: 'nowrap' }}>{fmtDate(r.created_at)}</Td>
                    <Td>{r.banco_nombre}</Td>
                    <Td style={{ fontFamily: 'monospace', fontSize: 12 }}>{r.tipo_cuenta} {r.numero_cuenta_masked ?? ''}</Td>
                    <Td>{r.nombre_titular}</Td>
                    <Td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmtCOP(r.monto)}</Td>
                    <Td>
                      <StatusBadge status={estado(r.status)} />
                      {r.status === 'rechazado' && r.motivo && <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>{r.motivo}</div>}
                    </Td>
                  </Tr>
                ))}
              </Table>
            </div>
            <div className="tp-mobile-cards">
              {retiros.map((r) => (
                <div key={`m-${r.id}`} className="tp-hist-card">
                  <div className="tp-hist-card-top">
                    <span className="tp-hist-card-desc">{r.banco_nombre} · {r.numero_cuenta_masked ?? ''}</span>
                    <strong>{fmtCOP(r.monto)}</strong>
                  </div>
                  <div className="tp-hist-card-bottom">
                    <span>{fmtDate(r.created_at)}</span>
                    <StatusBadge status={estado(r.status)} />
                  </div>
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
