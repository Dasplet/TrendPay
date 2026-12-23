'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { adminApi, api } from '@/lib/api';
import { downloadCsv } from '@/lib/exportCsv';
import { Panel, PanelHeader, Btn, fmtDate } from '@/components/admin/ui';
import { FileSpreadsheet, FileText } from 'lucide-react';

type Reporte = { label: string; desc: string; period: string };

const EXPORTS: Reporte[] = [
  { label:'Transacciones · Mes actual',  desc:'Solo las del mes en curso',         period:'current' },
  { label:'Transacciones · 6 meses',     desc:'Últimos 6 meses de operaciones',        period:'6m'     },
  { label:'Transacciones · 12 meses',    desc:'Historial del último año',              period:'12m'    },
  { label:'Lista de usuarios',            desc:'Datos, saldos y KYC de todos',          period:'users'  },
  { label:'Reporte de comisiones',      desc:'Comisiones generadas por período',      period:'com'    },
  { label:'Cola de retiros',              desc:'Retiros pendientes y procesados',       period:'wd'     },
];

const REGULATORY: Reporte[] = [
  { label:'Informe UIAF mensual',  desc:'Operaciones inusuales · Superfinanciera', period:'uiaf' },
  { label:'Declaración DIAN',      desc:'Compatibilidad tributaria',               period:'dian' },
  { label:'Informe de actividad',  desc:'Resumen operacional del período',         period:'current' },
  { label:'Reporte de saldos',     desc:'Saldos totales en plataforma',            period:'saldos' },
];

type ReportData = { headers: string[]; rows: unknown[][] };

async function fetchTransaccionesReport(period: 'current' | '6m' | '12m'): Promise<ReportData> {
  const { data } = await adminApi.transactions({ limit: 1000 });
  let txs: any[] = data?.transacciones || [];
  const now = new Date();
  if (period === 'current') {
    txs = txs.filter((t: any) => {
      const d = new Date(t.created_at);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    });
  } else {
    const months = period === '6m' ? 6 : 12;
    const cutoff = new Date(now.getFullYear(), now.getMonth() - months + 1, 1);
    txs = txs.filter((t: any) => new Date(t.created_at) >= cutoff);
  }
  return {
    headers: ['Referencia', 'Descripción', 'Usuario', 'Monto', 'Comisión', 'Estado', 'Fecha'],
    rows: txs.map((t: any) => [t.codigo || '', t.descripcion || '', t.usuario_nombre || '', t.monto_neto || 0, t.comision_valor || 0, t.status || '', fmtDate(t.created_at)]),
  };
}

async function fetchUsuariosReport(): Promise<ReportData> {
  const { data } = await adminApi.users({ limit: 1000 });
  const users: any[] = data?.usuarios || [];
  return {
    headers: ['Nombre', 'Correo', 'Cédula', 'Rol', 'Saldo', 'KYC', 'Estado'],
    rows: users.map((u: any) => [u.nombre, u.correo, u.cedula, u.rol === 'admin' ? 'Admin' : 'Usuario', u.saldo || 0, u.kycNivel || u.kyc_nivel || 1, u.bloqueado ? 'Bloqueado' : 'Activo']),
  };
}

async function fetchSaldosReport(): Promise<ReportData> {
  const { data } = await adminApi.users({ limit: 1000 });
  const users: any[] = data?.usuarios || [];
  return {
    headers: ['Nombre', 'Cédula', 'Saldo'],
    rows: users.map((u: any) => [u.nombre, u.cedula, u.saldo || 0]),
  };
}

async function fetchComisionesReport(): Promise<ReportData> {
  const { data } = await adminApi.transactions({ limit: 1000 });
  const txs: any[] = data?.transacciones || [];
  const bycat: Record<string, number> = {};
  txs.forEach((t: any) => { const cat = t.categoria || 'otros'; bycat[cat] = (bycat[cat] || 0) + Number.parseFloat(t.comision_valor || 0); });
  return { headers: ['Categoría', 'Comisión total'], rows: Object.entries(bycat).map(([cat, val]) => [cat, val]) };
}

async function fetchRetirosReport(): Promise<ReportData> {
  const { data } = await adminApi.withdrawalsAll();
  const retiros: any[] = data?.retiros || [];
  return {
    headers: ['Banco', 'Titular', 'Usuario', 'Concepto', 'Monto', 'Estado', 'Fecha'],
    rows: retiros.map((w: any) => [w.banco_nombre || '', w.nombre_titular || '', w.usuario_nombre || '', w.concepto || '', w.monto || 0, w.status || '', fmtDate(w.created_at)]),
  };
}

const REPORT_FETCHERS: Record<string, () => Promise<ReportData>> = {
  current: () => fetchTransaccionesReport('current'),
  '6m':    () => fetchTransaccionesReport('6m'),
  '12m':   () => fetchTransaccionesReport('12m'),
  users:   fetchUsuariosReport,
  saldos:  fetchSaldosReport,
  com:     fetchComisionesReport,
  wd:      fetchRetirosReport,
};

const BLOCKED_PERIOD_MSGS: Record<string, string> = {
  dian: 'La declaración DIAN requiere preparación contable manual — no se genera automáticamente',
  uiaf: 'El informe UIAF requiere criterios de operación inusual definidos por tu oficial de cumplimiento — usa "Transacciones" como punto de partida',
};

export default function ReportesPage() {
  const [loading, setLoading] = useState<string | null>(null);

  async function exportReport(period: string, label: string) {
    const blockedMsg = BLOCKED_PERIOD_MSGS[period];
    if (blockedMsg) { toast.error(blockedMsg); return; }

    const fetcher = REPORT_FETCHERS[period];
    if (!fetcher) return;

    setLoading(period + label);
    try {
      const { headers, rows } = await fetcher();
      if (rows.length === 0) {
        toast.error('No hay datos para exportar en este período');
        return;
      }
      downloadCsv(label, headers, rows);
    } catch {
      toast.error('No se pudo generar el reporte');
    } finally {
      setLoading(null);
    }
  }

  const filas = (lista: Reporte[]) => (
    <div className="adm-filas adm-filas-apila">
      {lista.map(r => (
        <div key={r.label}>
          <div><strong>{r.label}</strong><small>{r.desc}</small></div>
          <div className="adm-acciones">
            <Btn variant="ghost" disabled={loading === r.period + r.label} onClick={() => exportReport(r.period, r.label)}><FileText size={16} /> CSV</Btn>
            <Btn variant="ghost" disabled={loading === r.period + r.label} onClick={() => exportReport(r.period, r.label)}><FileSpreadsheet size={16} /> Excel</Btn>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="adm-grid-1-1 adm-parejo">
      <Panel>
        <PanelHeader title="Exportación de datos" />
        {filas(EXPORTS)}
      </Panel>
      <Panel>
        <PanelHeader title="Reportes regulatorios" />
        {filas(REGULATORY)}
      </Panel>
    </div>
  );
}
