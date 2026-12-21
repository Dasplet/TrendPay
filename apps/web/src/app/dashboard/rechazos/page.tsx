'use client';

import { useState } from 'react';
import { AlertTriangle, Ban, Copy, Download } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { kushkiApi } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { Panel, PanelHeader, Table, Td, Tr, Btn, fmtDate } from '@/components/admin/ui';
import { downloadCsv } from '@/lib/exportCsv';

// Consignaciones rechazadas (QR cancelado o vencido, PSE o tarjeta rechazados), las que se pagaron después de cancelar el QR y los
// posibles cobros dobles (el comprador pagó dos veces el mismo valor en la misma tienda). La cuenta principal ve toda la empresa;
// cada tienda, lo suyo.
const PERIODOS = [
  { clave: 'hoy', etiqueta: 'Hoy' },
  { clave: 'ayer', etiqueta: 'Ayer' },
  { clave: '7d', etiqueta: '7 días' },
  { clave: '30d', etiqueta: '30 días' },
  { clave: 'mes', etiqueta: 'Este mes' },
  { clave: 'mes_anterior', etiqueta: 'Mes anterior' },
  { clave: 'todo', etiqueta: 'Todo' },
] as const;

const METODOS: Record<string, string> = { breb: 'QR Bre-B', pse: 'PSE', tarjeta: 'Tarjeta', datafono: 'Cobro con datáfono', web: 'Pago web' };

interface Pago {
  id: string; metodo: string; estado: string; monto: number; createdAt: string; ticket: string | null;
  referencia: string; tienda: string; motivo: string | null; causa: string | null; segundosEnPantalla: number | null; pagadoTrasCancelar: boolean;
}
interface Respuesta {
  minutosCobroDoble: number;
  rechazados: Pago[];
  pagadosTrasCancelar: Pago[];
  posiblesDobles: { tienda: string; monto: number; pagos: Pago[] }[];
  resumen: { rechazados: number; montoRechazado: number; pagadosTrasCancelar: number; posiblesDobles: number; porCausa: Record<string, number> };
}

const gris = { fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.5)' } as const;

const CAUSAS: Record<string, string> = {
  cancelado_tienda: 'Canceló la tienda', vencido: 'Se venció (10 min)', rechazado_kushki: 'Kushki o el banco', tarjeta_rechazada: 'Tarjeta rechazada', sin_dato: 'Sin dato (antes del 20-dic)',
};

// Cuánto estuvo el QR en pantalla antes de cancelarse, vencerse o rechazarse
function duracion(s: number | null) {
  if (s === null) return '—';
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

function Referencia({ p }: Readonly<{ p: Pago }>) {
  return (
    <span style={{ fontFamily: 'monospace', fontSize: 12 }}>
      {p.ticket ? `Ticket ${p.ticket}` : 'Sin ticket de Kushki'}
    </span>
  );
}

export default function RechazosPage() {
  const user = useAuthStore((s) => s.user);
  const esTienda = !!user?.cuentaPadre;
  const [periodo, setPeriodo] = useState<string>('30d');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['rechazos', periodo],
    queryFn: () => kushkiApi.rechazos(periodo).then((r) => r.data as Respuesta),
    refetchInterval: 60_000,
  });

  const r = data;
  const columnasTienda = esTienda ? [] : ['Tienda'];

  function exportarCsv() {
    if (!r) return;
    const fila = (tipo: string, p: Pago) => [tipo, fmtDate(p.createdAt), p.tienda, METODOS[p.metodo] ?? p.metodo, p.monto, p.ticket ?? '', p.referencia, p.motivo ?? '', p.segundosEnPantalla ?? ''];
    downloadCsv(`rechazos-${periodo}`, ['Tipo', 'Fecha', 'Tienda', 'Medio', 'Monto', 'Ticket Kushki', 'Referencia', 'Motivo', 'Segundos en pantalla'], [
      ...r.posiblesDobles.flatMap((g) => g.pagos.map((p) => fila('Posible cobro doble', p))),
      ...r.pagadosTrasCancelar.map((p) => fila('Pagado después de cancelar', p)),
      ...r.rechazados.map((p) => fila('Rechazada', p)),
    ]);
  }

  return (
    <div className="tp-user-page">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {PERIODOS.map((p) => (
          <Btn key={p.clave} variant={periodo === p.clave ? 'primary' : 'ghost'} onClick={() => setPeriodo(p.clave)}>{p.etiqueta}</Btn>
        ))}
        <Btn variant="ghost" onClick={exportarCsv} disabled={!r}><Download size={13} /> CSV</Btn>
      </div>

      <div className="tp-kpis">
        <div className="tp-kpi"><span>Posibles cobros dobles</span><strong className={r?.resumen.posiblesDobles ? 'tp-danger' : undefined}>{r?.resumen.posiblesDobles ?? 0}</strong><small>Mismo valor, misma tienda, menos de {r?.minutosCobroDoble ?? 30} min</small></div>
        <div className="tp-kpi"><span>Pagadas después de cancelar</span><strong>{r?.resumen.pagadosTrasCancelar ?? 0}</strong><small>Se acreditaron igual a tu saldo</small></div>
        <div className="tp-kpi"><span>Rechazadas</span><strong>{r?.resumen.rechazados ?? 0}</strong><small>{fmtCOP(r?.resumen.montoRechazado ?? 0)} que no entraron</small></div>
      </div>

      {isError && <p className="tp-danger" style={{ fontSize: 13 }}>No se pudieron cargar los rechazos.</p>}
      {isLoading && <p className="tp-empty">Cargando…</p>}

      {r && (
        <>
          <Panel>
            <PanelHeader title="Posibles cobros dobles" icon={<Copy size={16} />} />
            <p style={{ fontSize: 12, margin: '0 16px 10px', opacity: 0.75 }}>
              Pagos acreditados del mismo valor en la misma tienda con menos de {r.minutosCobroDoble} minutos de diferencia. Suele pasar cuando el
              QR se ve rechazado o se cancela, se genera otro y el comprador paga los dos. Si el comprador lo confirma, devuélvele uno de los pagos.
            </p>
            {r.posiblesDobles.length === 0 ? <EmptyState title="Sin cobros dobles en este periodo" /> : (
              <Table headers={['Fecha', ...columnasTienda, 'Medio', 'Monto', 'Referencia', 'Nota']}>
                {r.posiblesDobles.flatMap((g, i) => g.pagos.map((p, j) => (
                  <Tr key={p.id}>
                    <Td style={{ whiteSpace: 'nowrap', fontSize: 12, borderTop: j === 0 && i > 0 ? '2px solid rgba(220,80,80,.35)' : undefined }}>{fmtDate(p.createdAt)}</Td>
                    {!esTienda && <Td>{p.tienda}</Td>}
                    <Td>{METODOS[p.metodo] ?? p.metodo}</Td>
                    <Td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmtCOP(p.monto)}</Td>
                    <Td><Referencia p={p} /></Td>
                    <Td style={gris}>{j === 0 ? `Grupo ${i + 1}: ${g.pagos.length} pagos de ${fmtCOP(g.monto)}` : 'Mismo valor'}{p.pagadoTrasCancelar ? ' · pagado después de cancelar el QR' : ''}</Td>
                  </Tr>
                )))}
              </Table>
            )}
          </Panel>

          <Panel>
            <PanelHeader title="Pagadas después de cancelar el QR" icon={<AlertTriangle size={16} />} />
            <p style={{ fontSize: 12, margin: '0 16px 10px', opacity: 0.75 }}>
              El QR se canceló o venció, pero el comprador alcanzó a pagarlo. El dinero se acreditó a tu saldo. Revisa que no le hayas cobrado otra vez.
            </p>
            {r.pagadosTrasCancelar.length === 0 ? <EmptyState title="Ninguna en este periodo" /> : (
              <Table headers={['Fecha', ...columnasTienda, 'Monto', 'Referencia']}>
                {r.pagadosTrasCancelar.map((p) => (
                  <Tr key={p.id}>
                    <Td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{fmtDate(p.createdAt)}</Td>
                    {!esTienda && <Td>{p.tienda}</Td>}
                    <Td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmtCOP(p.monto)}</Td>
                    <Td><Referencia p={p} /></Td>
                  </Tr>
                ))}
              </Table>
            )}
          </Panel>

          <Panel>
            <PanelHeader title={`Rechazadas: QR, PSE y tarjetas (${r.rechazados.length})`} icon={<Ban size={16} />} />
            <p style={{ fontSize: 12, margin: '0 16px 10px', opacity: 0.75 }}>
              No entraron a tu saldo. Si un comprador dice que sí le descontaron una de estas, compártenos la fecha, la hora y el valor para revisarla con Kushki.
            </p>
            {r.rechazados.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 16px 12px' }}>
                {Object.entries(r.resumen.porCausa).sort((a, b) => b[1] - a[1]).map(([c, k]) => (
                  <span key={c} style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, background: 'rgba(133,46,199,.12)' }}>{CAUSAS[c] ?? c}: <b>{k}</b></span>
                ))}
              </div>
            )}
            {r.rechazados.length === 0 ? <EmptyState title="Sin rechazos en este periodo" /> : (
              <Table headers={['Fecha', ...columnasTienda, 'Medio', 'Monto', 'Referencia', 'Motivo', 'En pantalla']}>
                {r.rechazados.map((p) => (
                  <Tr key={p.id}>
                    <Td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{fmtDate(p.createdAt)}</Td>
                    {!esTienda && <Td>{p.tienda}</Td>}
                    <Td>{METODOS[p.metodo] ?? p.metodo}</Td>
                    <Td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmtCOP(p.monto)}</Td>
                    <Td><Referencia p={p} /></Td>
                    <Td style={gris}>{p.motivo}</Td>
                    <Td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{duracion(p.segundosEnPantalla)}</Td>
                  </Tr>
                ))}
              </Table>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
