'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Download } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Franja, Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';
import { CuentaDeCobro, SelectorMes, csvDeComisiones, nombreDelMes, ultimosMeses, type EmpresaComisiones } from '@/components/EstadoComisiones';

// Lo que TrendPay debe facturarle a cada empresa en el mes: sus comisiones, por canal. Se descarga en CSV para emitir las facturas
// electrónicas con el proveedor de facturación.
export default function FacturacionPage() {
  const [mes, setMes] = useState(() => ultimosMeses()[0]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['admin-facturacion', mes], queryFn: () => adminApi.facturacion(mes), select: (d) => d.data });
  const empresas: EmpresaComisiones[] = data?.empresas ?? [];
  // Con una sola empresa su detalle sale abierto de una vez ('' = la cerraron a mano)
  const visible = abierta ?? (empresas.length === 1 ? empresas[0].titularId : '');

  return (
    <Panel>
      <PanelHeader title="Facturación de comisiones"
        actions={<>
          <SelectorMes mes={mes} setMes={(m) => { setMes(m); setAbierta(null); }} />
          <Btn variant="ghost" onClick={() => csvDeComisiones(mes, empresas)} disabled={empresas.length === 0}><Download size={16} /> CSV</Btn>
        </>} />
      <p className="adm-texto">
        Lo que TrendPay le cobró de comisión a cada empresa (con sus tiendas) en <strong>{nombreDelMes(mes)}</strong>, por concepto.
        Con estas cifras se emite la factura electrónica de cada empresa. El IVA, si aplica, lo calcula la factura.
      </p>
      <Franja dentro items={[
        { label: 'Total a facturar', value: fmt(data?.total?.comision ?? 0) },
        { label: 'Empresas', value: String(empresas.length) },
        { label: 'Valor cobrado', value: fmt(data?.total?.valor ?? 0) },
      ]} />
      {isLoading && <p className="adm-vacio">Cargando…</p>}
      {!isLoading && empresas.length === 0 && <p className="adm-vacio">No hubo comisiones en este mes</p>}
      {empresas.map((e) => (
        <div key={e.titularId}>
          <button type="button" className="adm-desplegar" aria-expanded={visible === e.titularId} onClick={() => setAbierta(visible === e.titularId ? '' : e.titularId)}>
            <div><strong>{e.nombre}</strong><span className="adm-sub">{e.operaciones.toLocaleString('es-CO')} operaciones</span></div>
            <strong>{fmt(e.comision)}</strong>
            <ChevronDown size={16} />
          </button>
          {visible === e.titularId && <CuentaDeCobro empresa={e} mes={mes} />}
        </div>
      ))}
    </Panel>
  );
}
