'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { walletApi } from '@/lib/api';
import { fmtCOP } from '@/components/user/UserTheme';
import { Panel, PanelCabecera } from '@/components/user/piezas';
import { csvDeComisiones, nombreDelMes, ultimosMeses, type EmpresaComisiones } from '@/components/EstadoComisiones';

// La cuenta principal ve, mes a mes, las comisiones que le cobró TrendPay (con sus tiendas), por concepto: lo que se le factura.
export default function ComisionesDelMesPage() {
  const [mes, setMes] = useState(() => ultimosMeses()[0]);
  const { data, isLoading } = useQuery({ queryKey: ['comisiones-del-mes', mes], queryFn: () => walletApi.comisionesDelMes(mes), select: (d) => d.data, retry: false });
  const empresa: EmpresaComisiones | null = data?.empresa ?? null;

  return (
    <div className="tp-user-page">
      <Panel>
        <PanelCabecera
          apilar
          title={empresa?.nombre ?? 'Comisiones del mes'}
          sub={empresa ? `NIT / cédula ${empresa.documento}` : undefined}
          actions={
            <>
              <select className="tp-select-mes" value={mes} onChange={(e) => setMes(e.target.value)} aria-label="Mes">
                {ultimosMeses().map((m) => <option key={m} value={m}>{nombreDelMes(m)}</option>)}
              </select>
              <button type="button" className="tp-boton-suave" onClick={() => empresa && csvDeComisiones(mes, [empresa])} disabled={!empresa}><Download size={16} /> CSV</button>
              <button type="button" className="tp-boton-suave" onClick={() => window.print()} disabled={!empresa}><Printer size={16} /> PDF</button>
            </>
          }
        />
        {isLoading && <p className="tp-empty">Cargando…</p>}
        {!isLoading && !empresa && <p className="tp-empty">No hubo comisiones en este mes</p>}
        {empresa && (
          <>
            <div className="tp-cifra-panel">
              <span>Comisiones de TrendPay, {nombreDelMes(mes)}</span>
              <strong>{fmtCOP(empresa.comision)}</strong>
            </div>
            <div className="tp-tabla-ancha">
              <table className="tp-tabla tp-tabla-justa">
                <thead><tr><th>Concepto</th><th className="tp-num">Operaciones</th><th className="tp-num">Valor cobrado</th><th className="tp-num">Comisión</th></tr></thead>
                <tbody>
                  {empresa.porCanal.map((c) => (
                    <tr key={c.canal} className="tp-fila-detalle">
                      <td><span>Comisión por </span>{c.etiqueta}</td>
                      <td className="tp-num">{c.operaciones.toLocaleString('es-CO')}</td>
                      <td className="tp-num">{fmtCOP(c.valor)}</td>
                      <td className="tp-num">{fmtCOP(c.comision)}</td>
                    </tr>
                  ))}
                  <tr className="tp-fila-total">
                    <td>Total</td>
                    <td className="tp-num">{empresa.operaciones.toLocaleString('es-CO')}</td>
                    <td className="tp-num">{fmtCOP(empresa.valor)}</td>
                    <td className="tp-num">{fmtCOP(empresa.comision)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="tp-nota tp-nota-pie">
              Comisión de TrendPay (porcentaje + parte fija por operación) descontada o cobrada en cada operación exitosa del mes, en hora de Colombia.
              Es la base de la factura electrónica de TrendPay; no es una factura.
            </p>
          </>
        )}
      </Panel>
    </div>
  );
}
