'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Receipt, Download } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';
import { CuentaDeCobro, SelectorMes, csvDeComisiones, nombreDelMes, ultimosMeses, type EmpresaComisiones } from '@/components/EstadoComisiones';

// Lo que TrendPay debe facturarle a cada empresa en el mes: sus comisiones, por canal. Se descarga en CSV para emitir las facturas
// electrónicas con el proveedor de facturación.
export default function FacturacionPage() {
  const [mes, setMes] = useState(() => ultimosMeses()[0]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['admin-facturacion', mes], queryFn: () => adminApi.facturacion(mes), select: (d) => d.data });
  const empresas: EmpresaComisiones[] = data?.empresas ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Panel>
        <PanelHeader title="Facturación de comisiones" icon={<Receipt size={16} />}
          actions={<>
            <SelectorMes mes={mes} setMes={(m) => { setMes(m); setAbierta(null); }} />
            <Btn variant="ghost" onClick={() => csvDeComisiones(mes, empresas)} disabled={empresas.length === 0}><Download size={13} /> CSV</Btn>
          </>} />
        <div style={{ padding: '14px 20px' }}>
          <p style={{ fontSize: 13, color: 'var(--adm-muted)', margin: '0 0 14px' }}>
            Lo que TrendPay le cobró de comisión a cada empresa (con sus tiendas) en <b style={{ textTransform: 'capitalize' }}>{nombreDelMes(mes)}</b>, por concepto.
            Con estas cifras se emite la factura electrónica de cada empresa. El IVA, si aplica, lo calcula la factura.
          </p>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
            <div><div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>TOTAL A FACTURAR</div><div style={{ fontSize: 24, fontWeight: 900, color: '#6CC998' }}>{fmt(data?.total?.comision ?? 0)}</div></div>
            <div><div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>EMPRESAS</div><div style={{ fontSize: 24, fontWeight: 900 }}>{empresas.length}</div></div>
            <div><div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>VALOR COBRADO</div><div style={{ fontSize: 24, fontWeight: 900 }}>{fmt(data?.total?.valor ?? 0)}</div></div>
          </div>
          {isLoading && <p style={{ fontSize: 13 }}>Cargando…</p>}
          {!isLoading && empresas.length === 0 && <p style={{ fontSize: 13, color: 'var(--adm-muted)' }}>No hubo comisiones en este mes.</p>}
          {empresas.map((e) => (
            <div key={e.titularId} style={{ border: '1px solid rgba(133,46,199,.18)', borderRadius: 12, marginBottom: 10 }}>
              <button type="button" onClick={() => setAbierta(abierta === e.titularId ? null : e.titularId)}
                style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 14px', background: 'transparent', border: 'none', color: 'var(--adm-text)', cursor: 'pointer', textAlign: 'left' }}>
                <span><b>{e.nombre}</b> <span style={{ fontSize: 12, color: 'var(--adm-muted)' }}>· {e.operaciones.toLocaleString('es-CO')} operaciones</span></span>
                <span style={{ fontWeight: 800, color: '#6CC998' }}>{fmt(e.comision)} {abierta === e.titularId ? '▲' : '▼'}</span>
              </button>
              {abierta === e.titularId && <div style={{ padding: '0 14px 14px' }}><CuentaDeCobro empresa={e} mes={mes} /></div>}
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
