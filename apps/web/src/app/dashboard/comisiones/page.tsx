'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer, Receipt } from 'lucide-react';
import { walletApi } from '@/lib/api';
import { Panel, PanelHeader, Btn } from '@/components/admin/ui';
import { CuentaDeCobro, SelectorMes, csvDeComisiones, ultimosMeses, type EmpresaComisiones } from '@/components/EstadoComisiones';

// La cuenta principal ve, mes a mes, las comisiones que le cobró TrendPay (con sus tiendas), por concepto: lo que se le factura.
export default function ComisionesDelMesPage() {
  const [mes, setMes] = useState(() => ultimosMeses()[0]);
  const { data, isLoading } = useQuery({ queryKey: ['comisiones-del-mes', mes], queryFn: () => walletApi.comisionesDelMes(mes), select: (d) => d.data, retry: false });
  const empresa: EmpresaComisiones | null = data?.empresa ?? null;

  return (
    <div className="tp-user-page">
      <Panel>
        <PanelHeader title="Comisiones del mes" icon={<Receipt size={16} />}
          actions={<>
            <SelectorMes mes={mes} setMes={setMes} />
            <Btn variant="ghost" onClick={() => empresa && csvDeComisiones(mes, [empresa])} disabled={!empresa}><Download size={13} /> CSV</Btn>
            <Btn variant="ghost" onClick={() => window.print()} disabled={!empresa}><Printer size={13} /> PDF</Btn>
          </>} />
        <div style={{ padding: '14px 20px' }}>
          {isLoading && <p style={{ fontSize: 13 }}>Cargando…</p>}
          {!isLoading && !empresa && <p style={{ fontSize: 13, color: 'var(--adm-muted)' }}>No hubo comisiones en este mes.</p>}
          {empresa && <CuentaDeCobro empresa={empresa} mes={mes} />}
        </div>
      </Panel>
    </div>
  );
}
