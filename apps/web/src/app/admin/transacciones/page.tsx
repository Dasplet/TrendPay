'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Filtros, Panel, PanelHeader, Table, Tr, Td, StatusBadge, Btn, fmt, fmtDate, fmtFecha } from '@/components/admin/ui';
import { Download, FileSpreadsheet, Search } from 'lucide-react';
import { downloadCsv } from '@/lib/exportCsv';
import { AYUDA_BUSQUEDA } from '@/lib/buscarTransacciones';

const FILTERS = ['Todas','Consigna','Cobro QR','Retiro','Envío'];

export default function TransaccionesPage() {
  const [filter, setFilter] = useState('Todas');
  const [search, setSearch] = useState('');
  // La búsqueda la hace el servidor sobre TODAS las transacciones (por número, ticket de Kushki, usuario o valor exacto);
  // se espera a que se deje de escribir
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-transactions', q],
    queryFn: () => adminApi.transactions({ limit: 300, q: q || undefined }),
    select: d => d.data,
  });

  let txs: any[] = data?.transacciones || [];
  if (filter !== 'Todas') txs = txs.filter((t:any) => t.categoria?.toLowerCase().includes(filter.toLowerCase().replace(' ','_')));

  function exportarCsv() {
    downloadCsv('transacciones', ['Referencia', 'Descripción', 'Usuario', 'Monto', 'Comisión', 'Estado', 'Fecha'],
      txs.map((t: any) => [t.codigo || '', t.descripcion || '', t.usuario_nombre || '', t.monto_neto || 0, t.comision_valor || 0, t.status || '', fmtDate(t.created_at)]));
  }

  let rows: React.ReactNode;
  if (isLoading) {
    rows = <Tr><Td className="adm-vacio" colSpan={7}>Cargando…</Td></Tr>;
  } else if (txs.length === 0) {
    rows = <Tr><Td className="adm-vacio" colSpan={7}>Sin transacciones</Td></Tr>;
  } else {
    rows = txs.map((t:any) => (
      <Tr key={t.id}>
        <Td className="adm-mono">{(t.codigo||'—').slice(0,16)}{t.ticket && <small>Ticket {t.ticket}</small>}</Td>
        <Td className="adm-corte">{t.descripcion}</Td>
        <Td>{t.usuario_nombre||'—'}</Td>
        <Td className="adm-monto"><span className={/^rechazad/.test(t.status) ? 'tp-monto-rechazado' : undefined}>{Number.parseFloat(t.monto_neto)>0?'+':''}{fmt(t.monto_neto||0)}</span></Td>
        <Td>{fmt(t.comision_valor||0)}{t.comision_valor > 0 && t.comision_pct != null ? <small>{Number(t.comision_pct)}%</small> : null}</Td>
        <Td><StatusBadge status={t.status} /></Td>
        <Td className="adm-gris adm-nowrap">{fmtFecha(t.created_at)}</Td>
      </Tr>
    ));
  }

  return (
    <Panel>
      <PanelHeader title={`${txs.length} transacciones`}
        actions={
          <>
            <div className="adm-buscar">
              <Search size={16} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder={AYUDA_BUSQUEDA} aria-label="Buscar transacciones" style={{ width: 320 }} />
            </div>
            <Btn variant="ghost" onClick={exportarCsv}><Download size={16} /> CSV</Btn>
            <Btn variant="ghost" onClick={exportarCsv}><FileSpreadsheet size={16} /> Excel</Btn>
          </>
        }
      />

      <div className="adm-filtros">
        <Filtros nombre="Tipo de transacción" activa={filter} onElegir={setFilter} opciones={FILTERS.map(f => ({ clave: f, etiqueta: f }))} />
      </div>

      <Table headers={['Referencia','Descripción','Usuario','Monto','Comisión','Estado','Fecha']} numericas={['Monto','Comisión']}>
        {rows}
      </Table>
    </Panel>
  );
}
