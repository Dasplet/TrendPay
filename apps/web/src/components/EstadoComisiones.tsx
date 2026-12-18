'use client';
import { fmt } from '@/components/admin/ui';
import { downloadCsv } from '@/lib/exportCsv';

// Cuenta de cobro de comisiones de un mes: lo que TrendPay le cobró a una empresa, por canal. Es la base de la factura electrónica.

export type FilaCanal = { canal: string; etiqueta: string; operaciones: number; valor: number; comision: number };
export type EmpresaComisiones = { titularId: string; nombre: string; documento: string; correo?: string; operaciones: number; valor: number; comision: number; porCanal: FilaCanal[] };

const NOMBRES_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function nombreDelMes(mes: string) {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMBRES_MES[m - 1] ?? ''} de ${a}`;
}

// Los últimos 12 meses en Colombia, del más reciente al más viejo ("AAAA-MM")
export function ultimosMeses(n = 12): string[] {
  const local = new Date(Date.now() - 5 * 3_600_000);
  const meses: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - i, 1));
    meses.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return meses;
}

export function SelectorMes({ mes, setMes }: Readonly<{ mes: string; setMes: (m: string) => void }>) {
  return (
    <select value={mes} onChange={(e) => setMes(e.target.value)} aria-label="Mes"
      style={{ background: 'var(--adm-panel)', border: '1px solid rgba(133,46,199,.3)', borderRadius: 10, padding: '7px 12px', fontSize: 12, color: 'var(--adm-text)', cursor: 'pointer', textTransform: 'capitalize' }}>
      {ultimosMeses().map((m) => <option key={m} value={m}>{nombreDelMes(m)}</option>)}
    </select>
  );
}

export function csvDeComisiones(mes: string, empresas: EmpresaComisiones[]) {
  downloadCsv(`comisiones-${mes}`, ['Empresa', 'NIT / cédula', 'Concepto', 'Operaciones', 'Valor cobrado', 'Comisión TrendPay'],
    empresas.flatMap((e) => [
      ...e.porCanal.map((f) => [e.nombre, e.documento, `Comisión por ${f.etiqueta.toLowerCase()}`, f.operaciones, f.valor, f.comision]),
      [e.nombre, e.documento, 'TOTAL', e.operaciones, e.valor, e.comision],
    ]));
}

const celda = { padding: '9px 12px', borderBottom: '1px solid rgba(var(--adm-fg-rgb),.07)', fontSize: 13 } as const;

export function CuentaDeCobro({ empresa, mes }: Readonly<{ empresa: EmpresaComisiones; mes: string }>) {
  return (
    <div className="cuenta-de-cobro" style={{ padding: '4px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 800 }}>{empresa.nombre}</div>
          <div style={{ fontSize: 12, color: 'var(--adm-muted)' }}>NIT / cédula {empresa.documento}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 12, color: 'var(--adm-muted)' }}>Comisiones de TrendPay · <span style={{ textTransform: 'capitalize' }}>{nombreDelMes(mes)}</span></div>
          <div style={{ fontSize: 22, fontWeight: 900, color: '#6CC998' }}>{fmt(empresa.comision)}</div>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', fontSize: 11, color: 'var(--adm-muted)', textTransform: 'uppercase' }}>
              <th style={celda}>Concepto</th><th style={celda}>Operaciones</th><th style={celda}>Valor cobrado</th><th style={celda}>Comisión</th>
            </tr>
          </thead>
          <tbody>
            {empresa.porCanal.map((f) => (
              <tr key={f.canal}>
                <td style={celda}>Comisión por {f.etiqueta.toLowerCase()}</td>
                <td style={celda}>{f.operaciones.toLocaleString('es-CO')}</td>
                <td style={celda}>{fmt(f.valor)}</td>
                <td style={{ ...celda, fontWeight: 700 }}>{fmt(f.comision)}</td>
              </tr>
            ))}
            <tr>
              <td style={{ ...celda, fontWeight: 800 }}>Total</td>
              <td style={{ ...celda, fontWeight: 800 }}>{empresa.operaciones.toLocaleString('es-CO')}</td>
              <td style={{ ...celda, fontWeight: 800 }}>{fmt(empresa.valor)}</td>
              <td style={{ ...celda, fontWeight: 900, color: '#6CC998' }}>{fmt(empresa.comision)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 11, color: 'var(--adm-muted)', margin: '10px 0 0' }}>
        Comisión de TrendPay (porcentaje + parte fija por operación) descontada o cobrada en cada operación exitosa del mes, en hora de Colombia.
        Es la base de la factura electrónica de TrendPay; no es una factura.
      </p>
    </div>
  );
}
