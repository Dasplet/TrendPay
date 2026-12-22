'use client';
import { Table, Td, Tr, fmt } from '@/components/admin/ui';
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
    <select value={mes} onChange={(e) => setMes(e.target.value)} aria-label="Mes" className="adm-select">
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

export function CuentaDeCobro({ empresa, mes }: Readonly<{ empresa: EmpresaComisiones; mes: string }>) {
  return (
    <div className="cuenta-de-cobro">
      <p className="adm-texto">NIT / cédula {empresa.documento} · comisiones de TrendPay en {nombreDelMes(mes)}</p>
      <Table headers={['Concepto', 'Operaciones', 'Valor cobrado', 'Comisión']} numericas={['Operaciones', 'Valor cobrado', 'Comisión']}>
        {empresa.porCanal.map((f) => (
          <Tr key={f.canal}>
            <Td>Comisión · {f.etiqueta}</Td>
            <Td>{f.operaciones.toLocaleString('es-CO')}</Td>
            <Td>{fmt(f.valor)}</Td>
            <Td>{fmt(f.comision)}</Td>
          </Tr>
        ))}
        <Tr className="adm-fila-total">
          <Td>Total</Td>
          <Td>{empresa.operaciones.toLocaleString('es-CO')}</Td>
          <Td>{fmt(empresa.valor)}</Td>
          <Td>{fmt(empresa.comision)}</Td>
        </Tr>
      </Table>
      <p className="tp-nota tp-nota-pie">
        Comisión de TrendPay (porcentaje + parte fija por operación) descontada o cobrada en cada operación exitosa del mes, en hora de Colombia.
        Es la base de la factura electrónica de TrendPay; no es una factura.
      </p>
    </div>
  );
}
