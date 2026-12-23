'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { fmt, fmtDate } from '@/components/admin/ui';
import {
  ACCENT, ACCENT_L, AlertItem, AMBER, BarRow, BLUE, clamp, GREEN, KpiRing, LinkPill, Panel, PanelTitle, RED, StatStrip, StatusBadge, Table, Td, Tr,
  type NivelAlerta,
} from '@/components/admin/dash';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';

// Periodos que se pueden ver (los mismos que entiende el servidor)
const PERIODOS = [
  { clave: 'hoy', label: 'Hoy' }, { clave: 'ayer', label: 'Ayer' }, { clave: '7d', label: 'Últimos 7 días' }, { clave: '15d', label: 'Últimos 15 días' },
  { clave: 'mes', label: 'Este mes' }, { clave: 'mes_anterior', label: 'Mes anterior' },
  { clave: '1m', label: 'Un mes hacia atrás' }, { clave: '3m', label: 'Últimos 3 meses' }, { clave: '6m', label: 'Últimos 6 meses' },
  { clave: '12m', label: 'Últimos 12 meses (año)' }, { clave: 'todo', label: 'Todas las operaciones' },
] as const;

const TIPOS = [
  { clave: 'consigna', label: 'Consignaciones', color: ACCENT_L },
  { clave: 'cobro', label: 'Cobros QR', color: GREEN },
  { clave: 'envio', label: 'Envíos', color: BLUE },
  { clave: 'retiro', label: 'Retiros', color: RED },
  { clave: 'datafono', label: 'Datáfonos', color: AMBER },
  { clave: 'web', label: 'Página web', color: ACCENT },
  { clave: 'smartlink', label: 'Smartlinks', color: '#2ec4c4' },
] as const;

// Todas las consultas del dashboard se refrescan solas (tiempo real) y al volver a la pestaña
const VIVO = { refetchInterval: 15_000, refetchOnWindowFocus: true } as const;
const selector = { width: 210, background: 'var(--adm-panel)', border: '1px solid rgba(242,106,27,.3)', borderRadius: 10, padding: '7px 12px', fontSize: 12, color: 'var(--adm-text)', cursor: 'pointer' } as const;
const num = (v: any) => Number.parseFloat(v) || 0;
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);

function fmtAxis(v: number) {
  if (v >= 1000000) return `$${(v / 1000000).toFixed(1)}M`;
  if (v >= 1000) return `$${Math.round(v / 1000)}k`;
  return '$0';
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: 'var(--adm-panel)', border: '1px solid rgba(242,106,27,.35)', borderRadius: 10, padding: '10px 14px', fontSize: 12 }}>
      <div style={{ color: 'var(--adm-muted)', marginBottom: 6 }}>{label}</div>
      {payload.map((p: any) => <div key={p.name} style={{ color: p.color, fontWeight: 600 }}>{p.name}: {fmt(p.value || 0)}</div>)}
    </div>
  );
}

function diasDesde(fecha: string) {
  return Math.floor((Date.now() - new Date(fecha).getTime()) / 86_400_000);
}

export default function AdminDashboard() {
  const [period, setPeriod] = useState('todo');
  // '' = panel general (toda la plataforma); si no, el id de la cuenta principal del comercio (ella y sus sedes)
  const [comercio, setComercio] = useState('');
  const periodoLabel = PERIODOS.find((p) => p.clave === period)?.label ?? '';
  const filtro = comercio || undefined;
  const { data: metricsData } = useQuery({ queryKey: ['admin-metrics', period, comercio], queryFn: () => adminApi.metrics(period, comercio), select: (d) => d.data, ...VIVO });
  const { data: txData } = useQuery({ queryKey: ['admin-tx', period, comercio], queryFn: () => adminApi.transactions({ limit: 7, periodo: period, comercio: filtro }), select: (d) => d.data, ...VIVO });
  const { data: usersData } = useQuery({ queryKey: ['admin-users'], queryFn: () => adminApi.users({ limit: 200 }), select: (d) => d.data, ...VIVO });
  const { data: chartData } = useQuery({ queryKey: ['admin-chart', period, comercio], queryFn: () => adminApi.chart(period, comercio), select: (d) => d.data, ...VIVO });
  const { data: pendData } = useQuery({ queryKey: ['admin-pending'], queryFn: () => adminApi.pending(), select: (d) => d.data, ...VIVO });
  const { data: kushkiData } = useQuery({ queryKey: ['admin-kushki-pagos', '', period, comercio], queryFn: () => adminApi.kushkiPagos({ periodo: period, comercio: filtro }), select: (d) => d.data, ...VIVO });
  const { data: rentData } = useQuery({ queryKey: ['admin-rentabilidad', period, comercio], queryFn: () => adminApi.rentabilidad(period, comercio), select: (d) => d.data, ...VIVO });

  const m = metricsData?.metricas || {};
  const txs: any[] = txData?.transacciones || [];
  const todos: any[] = usersData?.usuarios || [];
  // Comercios = cuentas principales de clientes (las sedes van dentro de su empresa)
  const comercios = todos.filter((u) => u.rol !== 'admin' && !u.cuentaPadreId).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'));
  const nombreComercio = comercios.find((c) => c.id === comercio)?.nombre;
  const users = comercio ? todos.filter((u) => u.id === comercio || u.cuentaPadreId === comercio) : todos;
  const cedulas = new Set(users.map((u) => u.cedula));
  const pendientes: any[] = (pendData?.retiros || []).filter((r: any) => !comercio || cedulas.has(r.usuario_cedula));
  const ambito = nombreComercio ?? 'Todas las empresas';
  // Retiros a bancos: lo enviado en el periodo y lo que está esperando ahora (lo calcula el servidor)
  const retirosHechos = { cantidad: num(m.retiros_resumen?.hechos?.cantidad), monto: num(m.retiros_resumen?.hechos?.monto) };
  const retirosPend = { cantidad: num(m.retiros_resumen?.pendientes?.cantidad ?? m.retiros_pendientes ?? pendientes.length), monto: num(m.retiros_resumen?.pendientes?.monto) };
  const totalesKushki: Array<{ estado: string; cantidad: number; monto: number }> = kushkiData?.totales || [];

  // ── KPIs ──
  // Lo que forma el volumen: solo cobros (los reembolsos, retiros y ajustes van aparte)
  const cobros = num(m.cobros ?? m.operaciones);
  const cobrosExitosos = num(m.cobros_exitosos ?? m.operaciones_exitosas);
  const reembolsosMonto = num(m.reembolsos?.monto);
  const reembolsosCantidad = num(m.reembolsos?.cantidad);
  const volumen = num(m.total_volumen);
  const comisiones = num(m.total_comisiones);
  const comisionPct = num(m.comision_pct) || 3;
  const tasaEfectiva = pct(comisiones, volumen);
  const verificados = users.filter((u) => u.rol !== 'admin' && u.kycVerificado).length;
  const kushkiEstado = (e: string) => totalesKushki.find((t) => t.estado === e) || { estado: e, cantidad: 0, monto: 0 };
  const kOk = kushkiEstado('completado');
  const kPend = kushkiEstado('pendiente');
  const kRech = kushkiEstado('rechazado');

  // Las subcuentas muestran el saldo de su padre: contar solo titulares evita sumar la misma billetera varias veces.
  const clientes = users.filter((u) => u.rol !== 'admin');
  const titulares = clientes.filter((u) => !u.cuentaPadre);
  // El saldo y el número de billeteras vienen del servidor (suma real de todas las billeteras)
  const totalSaldo = m.saldo_plataforma === undefined ? titulares.reduce((s, u) => s + num(u.saldo), 0) : num(m.saldo_plataforma);
  const numBilleteras = m.billeteras ?? titulares.length;
  const subcuentas = clientes.length - titulares.length;

  // ── Operaciones por tipo ──
  const porTipo = TIPOS.map((t) => ({ ...t, cantidad: num(m.por_tipo?.[t.clave]?.cantidad), monto: num(m.por_tipo?.[t.clave]?.monto) }));
  const maxTipo = Math.max(...porTipo.map((t) => t.monto), 1);
  const topTipo = [...porTipo].sort((a, b) => b.monto - a.monto)[0];
  // Cuadre del saldo (lo calcula el servidor): volumen − comisiones − reembolsos − retiros ± ajustes. Con "todas las operaciones"
  // da exactamente el saldo en plataforma; con otro periodo es cuánto cambió el saldo en ese periodo.
  const cuadre = m.cuadre as { volumen: number; comisiones: number; reembolsos: number; retiros: number; ajustes_y_otros: number; cambio_de_saldo: number } | undefined;
  const netoCobrado = cuadre ? cuadre.volumen - cuadre.comisiones : 0;
  const billeterasTxt = `${numBilleteras} billetera${numBilleteras === 1 ? '' : 's'}`;
  const ajustesTxt = cuadre && Math.round(cuadre.ajustes_y_otros) !== 0 ? ` ${cuadre.ajustes_y_otros > 0 ? '+' : '−'} ajustes ${fmt(Math.abs(cuadre.ajustes_y_otros))}` : '';
  const subSaldo = !cuadre
    ? billeterasTxt
    : period === 'todo'
      ? `= volumen − comisiones − reembolsos ${fmt(cuadre.reembolsos)} − retiros ${fmt(cuadre.retiros)}${ajustesTxt} · ${billeterasTxt}`
      : `Cambio en el periodo: ${cuadre.cambio_de_saldo >= 0 ? '+' : '−'}${fmt(Math.abs(cuadre.cambio_de_saldo))} (reembolsos ${fmt(cuadre.reembolsos)} · retiros ${fmt(cuadre.retiros)})`;

  // ── Serie de la gráfica (la agrupa el servidor por hora, día, semana o mes según el periodo) ──
  const serie: { name: string; vol: number; com: number }[] = (chartData?.datos || []).map((d: any) => ({ name: d.etiqueta, vol: d.volumen, com: d.comisiones }));
  const stepX = Math.max(0, Math.ceil(serie.length / 10) - 1);
  const agrupadoPor: Record<string, string> = { hora: 'hora', dia: 'día', semana: 'semana', mes: 'mes' };

  // ── Cobros por canal, en todas las empresas (lo mismo que suma "Mis ventas") ──
  // QR Bre-B: todos los pagos por QR · Tarjeta: datáfonos Kushki One · En línea: página web y Smartlinks
  type FilaCanal = { cobros: number; bruto: number };
  const pc: Partial<Record<'datafono' | 'web' | 'link' | 'qr', FilaCanal>> = kushkiData?.canales || {};
  const fila = (...k: (keyof typeof pc)[]) => k.reduce((s, c) => ({ cobros: s.cobros + num(pc[c]?.cobros), bruto: s.bruto + num(pc[c]?.bruto) }), { cobros: 0, bruto: 0 });
  const porMetodo: { metodo: string; estado: string; cantidad: number }[] = kushkiData?.porMetodo || [];
  const qrOk = porMetodo.filter((t) => t.metodo === 'breb' && t.estado === 'completado').reduce((s, t) => s + num(t.cantidad), 0);
  const qrResueltos = porMetodo.filter((t) => t.metodo === 'breb' && t.estado !== 'pendiente').reduce((s, t) => s + num(t.cantidad), 0);
  const canales = [
    { metodo: 'qr', label: 'QR Bre-B', ...fila('qr'), color: GREEN, extra: ` · aprobación ${Math.round(pct(qrOk, qrResueltos))}%` },
    { metodo: 'tarjeta', label: 'Tarjeta (datáfonos)', ...fila('datafono'), color: ACCENT_L, extra: '' },
    { metodo: 'linea', label: 'En línea (página web y Smartlinks)', ...fila('web', 'link'), color: BLUE, extra: '' },
  ].map((c) => ({ ...c, monto: c.bruto }));
  const maxCanal = Math.max(...canales.map((c) => c.monto), 1);
  const totalKushki = kOk.cantidad + kPend.cantidad + kRech.cantidad;

  // ── Alertas calculadas con datos reales ──
  const alertas: Array<{ nivel: NivelAlerta; titulo: string; detalle: string; href?: string }> = [];
  if (pendientes.length > 0) {
    const masVieja = Math.max(...pendientes.map((r) => diasDesde(r.created_at)));
    const monto = pendientes.reduce((s, r) => s + num(r.monto), 0);
    alertas.push({
      nivel: masVieja >= 2 ? 'danger' : 'warn', titulo: `${pendientes.length} retiro${pendientes.length > 1 ? 's' : ''} por aprobar`,
      detalle: `${fmt(monto)} en espera${masVieja >= 1 ? ` · el más antiguo lleva ${masVieja} día${masVieja > 1 ? 's' : ''}` : ''}.`, href: '/admin/retiros',
    });
  }
  if (kPend.cantidad > 0) {
    alertas.push({ nivel: 'info', titulo: `${kPend.cantidad} pago${kPend.cantidad > 1 ? 's' : ''} Kushki pendiente${kPend.cantidad > 1 ? 's' : ''}`, detalle: `${fmt(kPend.monto)} esperando confirmación del banco. La conciliación corre cada 5 minutos.`, href: '/admin/pagos-kushki' });
  }
  const resueltosK = kOk.cantidad + kRech.cantidad;
  if (resueltosK >= 5 && pct(kRech.cantidad, resueltosK) > 30) {
    alertas.push({ nivel: 'warn', titulo: 'Muchos pagos Kushki rechazados', detalle: `${Math.round(pct(kRech.cantidad, resueltosK))}% de los pagos resueltos fueron rechazados.`, href: '/admin/pagos-kushki' });
  }
  const bloqueados = users.filter((u) => u.bloqueado).length;
  if (bloqueados > 0) alertas.push({ nivel: 'warn', titulo: `${bloqueados} cuenta${bloqueados > 1 ? 's' : ''} bloqueada${bloqueados > 1 ? 's' : ''}`, detalle: 'Bloqueadas por intentos fallidos de PIN o por un administrador.', href: '/admin/usuarios' });
  if (alertas.length === 0) alertas.push({ nivel: 'ok', titulo: 'Todo al día', detalle: 'No hay retiros pendientes, pagos por confirmar ni cuentas bloqueadas.' });

  const nuevos7d = users.filter((u) => u.createdAt && Date.now() - new Date(u.createdAt).getTime() < 7 * 86_400_000).length;
  const ticket = cobrosExitosos ? volumen / cobrosExitosos : 0; // promedio por cobro

  return (
    <div className="adm-clasico" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ fontSize: 12, color: 'var(--adm-muted)' }}>
          {nombreComercio ? <><b style={{ color: 'var(--adm-text)' }}>{nombreComercio}</b> y sus sedes</> : 'Panel general · toda la plataforma'} · {periodoLabel} · se actualiza solo cada 15 segundos
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select value={comercio} onChange={(e) => setComercio(e.target.value)} aria-label="Comercio a mostrar" style={selector}>
            <option value="">Panel general (todos)</option>
            {comercios.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Periodo a mostrar" style={selector}>
            {PERIODOS.map((p) => <option key={p.clave} value={p.clave}>{p.label}</option>)}
          </select>
        </div>
      </div>

      {/* KPIs */}
      <div className="adm-kpis">
        <KpiRing title="Volumen procesado" value={fmt(volumen)} ringPct={pct(cobrosExitosos, cobros)} ringLabel={`${Math.round(pct(cobrosExitosos, cobros))}%`}
          color={ACCENT_L} sub={`${cobrosExitosos.toLocaleString('es-CO')} cobros exitosos de ${cobros.toLocaleString('es-CO')}`} />
        <KpiRing title="Comisiones cobradas" value={fmt(comisiones)} ringPct={pct(tasaEfectiva, comisionPct)} ringLabel={`${tasaEfectiva.toFixed(1)}%`}
          color={GREEN} sub={`Tasa efectiva · general ${comisionPct}% + ${fmt(num(m.comision_fija))} · datáfonos ${m.comision_datafono_pct ?? 0}% + ${fmt(num(m.comision_fija))}`} />
        <KpiRing title="Reembolsos" value={fmt(reembolsosMonto)} ringPct={pct(reembolsosMonto, volumen)} ringLabel={`${pct(reembolsosMonto, volumen).toFixed(1)}%`}
          color={RED} sub={`${reembolsosCantidad.toLocaleString('es-CO')} reembolso${reembolsosCantidad === 1 ? '' : 's'} · % de lo cobrado que se devolvió`} />
        <KpiRing title="Clientes" value={String(clientes.length)} ringPct={pct(verificados, clientes.length)} ringLabel={`${Math.round(pct(verificados, clientes.length))}%`}
          color={BLUE} sub={`${verificados} verificados${subcuentas ? ` · ${subcuentas} sede${subcuentas > 1 ? 's' : ''}` : ''}`} />
        <KpiRing title="Retiros" value={fmt(retirosHechos.monto)} ringPct={pct(retirosHechos.cantidad, retirosHechos.cantidad + retirosPend.cantidad)} ringLabel={`${retirosHechos.cantidad}`}
          color={AMBER}
          sub={retirosPend.cantidad
            ? `${retirosHechos.cantidad} enviado${retirosHechos.cantidad === 1 ? '' : 's'} · ${retirosPend.cantidad} pendiente${retirosPend.cantidad === 1 ? '' : 's'} por ${fmt(retirosPend.monto)}`
            : `${retirosHechos.cantidad} enviado${retirosHechos.cantidad === 1 ? '' : 's'} · sin retiros pendientes`}
          subColor={retirosPend.cantidad ? AMBER : GREEN} />
        <KpiRing title="Pagos Kushki" value={fmt(kOk.monto)} ringPct={pct(kOk.cantidad, resueltosK)} ringLabel={`${Math.round(pct(kOk.cantidad, resueltosK))}%`}
          color={ACCENT} sub={`Aprobación · ${totalKushki} pagos`} />
        <KpiRing title="Saldo en plataforma" value={fmt(totalSaldo)} ringPct={pct(totalSaldo, netoCobrado)} ringLabel={`${Math.round(clamp(pct(totalSaldo, netoCobrado)))}%`}
          color={BLUE} sub={subSaldo} />
      </div>

      <Rentabilidad datos={rentData} ambito={ambito} periodoLabel={periodoLabel} />

      {/* Operaciones, gráfica y canales */}
      <div className="adm-dash-1-2">
        <Panel>
          <PanelTitle title="Operaciones por tipo" sub={`${porTipo.reduce((s, t) => s + t.cantidad, 0).toLocaleString("es-CO")} operaciones · ${periodoLabel}`} />
          <div style={{ padding: '14px 20px 8px' }}>
            {porTipo.map((t) => (
              <BarRow key={t.clave} label={t.label} value={fmt(t.monto)} pct={pct(t.monto, maxTipo)} color={t.color}
                sub={`${t.cantidad} operaciones · ${Math.round(pct(t.monto, porTipo.reduce((s, x) => s + x.monto, 0)))}% del volumen`} />
            ))}
          </div>
        </Panel>

        <Panel style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <PanelTitle title="Volumen vs comisiones" sub={`Dinero movido y comisiones cobradas · ${periodoLabel} · por ${agrupadoPor[chartData?.granularidad] ?? "día"}`} />
          {/* La gráfica ocupa todo el alto que deja el panel de al lado */}
          <div style={{ position: 'relative', flex: 1, minHeight: 300 }}>
            <div style={{ position: 'absolute', inset: '8px 14px 10px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={serie} margin={{ top: 10, right: 16, left: 6, bottom: 4 }}>
                <defs>
                  <linearGradient id="gVol" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={ACCENT_L} stopOpacity={0.55} /><stop offset="100%" stopColor={ACCENT_L} stopOpacity={0.02} /></linearGradient>
                  <linearGradient id="gCom" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={GREEN} stopOpacity={0.5} /><stop offset="100%" stopColor={GREEN} stopOpacity={0.02} /></linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(var(--adm-fg-rgb),.06)" />
                <XAxis dataKey="name" tick={{ fill: 'rgba(var(--adm-muted-rgb),.7)', fontSize: 10 }} axisLine={false} tickLine={false} interval={stepX} />
                <YAxis tickFormatter={fmtAxis} tick={{ fill: 'rgba(var(--adm-muted-rgb),.7)', fontSize: 10 }} axisLine={false} tickLine={false} />
                <Tooltip content={<ChartTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} />
                <Area type="monotone" dataKey="vol" name="Volumen" stroke={ACCENT_L} strokeWidth={2.5} fill="url(#gVol)" connectNulls={false} />
                <Area type="monotone" dataKey="com" name="Comisiones" stroke={GREEN} strokeWidth={2} fill="url(#gCom)" connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
            </div>
          </div>
        </Panel>
      </div>

      <div className="adm-dash-1-1">
        <Panel>
          <PanelTitle title="Cobros por canal" sub={`${ambito} · ${periodoLabel}`} action={<LinkPill href="/admin/datafonos">Ver ventas →</LinkPill>} />
          <div style={{ padding: '14px 20px 8px' }}>
            {canales.map((c) => (
              <BarRow key={c.metodo} label={c.label} value={fmt(c.monto)} pct={pct(c.monto, maxCanal)} color={c.color}
                sub={`${c.cobros} ${c.cobros === 1 ? 'pago' : 'pagos'}${c.extra}`} />
            ))}
          </div>
        </Panel>

        <Panel>
          <PanelTitle title="Estado de los pagos" sub={`Distribución de los pagos Kushki · ${periodoLabel}`} />
          <div style={{ padding: '14px 20px 8px' }}>
            <BarRow label="Completados" value={`${Math.round(pct(kOk.cantidad, totalKushki))}%`} pct={pct(kOk.cantidad, totalKushki)} color={GREEN} sub={`${kOk.cantidad} pagos · ${fmt(kOk.monto)}`} />
            <BarRow label="Pendientes" value={`${Math.round(pct(kPend.cantidad, totalKushki))}%`} pct={pct(kPend.cantidad, totalKushki)} color={AMBER} sub={`${kPend.cantidad} pagos · ${fmt(kPend.monto)}`} />
            <BarRow label="Rechazados" value={`${Math.round(pct(kRech.cantidad, totalKushki))}%`} pct={pct(kRech.cantidad, totalKushki)} color={RED} sub={`${kRech.cantidad} pagos`} />
          </div>
        </Panel>
      </div>

      <div className="adm-dash-2-1">
        <Panel style={{ minWidth: 0 }}>
          <PanelTitle title="Transacciones recientes" sub={`Los últimos movimientos ${nombreComercio ? `de ${nombreComercio}` : "de la plataforma"} · ${periodoLabel}`} action={<LinkPill href="/admin/transacciones">Ver todas →</LinkPill>} />
          <div style={{ paddingTop: 8 }}>
            <Table headers={['Referencia', 'Descripción', 'Usuario', 'Monto', 'Estado', 'Fecha']}>
              {txs.length === 0 ? (
                <Tr><Td style={{ textAlign: 'center', padding: 32, color: 'rgba(var(--adm-fg-rgb),.3)' }} colSpan={6}>Sin transacciones en este periodo</Td></Tr>
              ) : txs.slice(0, 7).map((t) => (
                <Tr key={t.id}>
                  <Td style={{ fontFamily: 'monospace', fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.4)' }}>{(t.codigo || '—').slice(0, 14)}</Td>
                  <Td style={{ fontSize: 12, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.descripcion}</Td>
                  <Td style={{ fontSize: 12, color: 'rgba(var(--adm-fg-rgb),.65)' }}>{(t.usuario_nombre || '—').split(' ')[0]}</Td>
                  <Td style={{ fontWeight: 700, color: num(t.monto_neto) >= 0 ? GREEN : RED }}>{fmt(t.monto_neto || 0)}</Td>
                  <Td><StatusBadge status={t.status} /></Td>
                  <Td style={{ fontSize: 11, color: 'rgba(var(--adm-fg-rgb),.4)', whiteSpace: 'nowrap' }}>{fmtDate(t.created_at)}</Td>
                </Tr>
              ))}
            </Table>
          </div>
        </Panel>

        <div className="adm-dash-lado">
          <Panel>
            <PanelTitle title="Saldos en plataforma" sub={`${titulares.length} billeteras · sin contar subcuentas dos veces`} />
            <div style={{ padding: '10px 20px 12px' }}>
              <div style={{ fontSize: 26, fontWeight: 900, color: 'var(--adm-text)', letterSpacing: '-.5px', marginBottom: 14 }}>{fmt(totalSaldo)}</div>
              {[...titulares].sort((a, b) => num(b.saldo) - num(a.saldo)).slice(0, 6).map((u, i) => (
                <BarRow key={u.id} label={u.nombre?.split(' ').slice(0, 2).join(' ') || '—'} value={fmt(num(u.saldo))} pct={pct(num(u.saldo), totalSaldo)}
                  color={[ACCENT_L, GREEN, BLUE, AMBER, RED, ACCENT][i % 6]} />
              ))}
            </div>
          </Panel>

          <Panel>
            <PanelTitle title="Alertas" sub="Calculadas con los datos de ahora" />
            <div style={{ padding: '4px 20px 10px' }}>
              {alertas.map((a) => <AlertItem key={a.titulo} {...a} />)}
            </div>
          </Panel>
        </div>
      </div>

      <StatStrip items={[
        { label: 'Saldo total en plataforma', value: fmt(totalSaldo) },
        { label: 'Ticket promedio', value: fmt(Math.round(ticket)) },
        { label: 'Tipo con más volumen', value: topTipo && topTipo.monto > 0 ? `${topTipo.label} (${fmt(topTipo.monto)})` : '—', color: ACCENT_L },
        { label: 'Usuarios nuevos · 7 días', value: String(nuevos7d), color: GREEN },
      ]} />
    </div>
  );
}

// ── Rentabilidad: lo cobrado, la comisión de TrendPay, lo que cobra Kushki (según sus tarifas, en Admin → Comisiones) y lo que queda ──
type FilaRent = { canal: string; etiqueta: string; tarifa: { pct: number; fija: number } | null; operaciones: number; valor: number; comision: number; costo: number | null; utilidad: number | null };
type DatosRent = { filas: FilaRent[]; totales: { valor: number; operaciones: number; comision: number; costo: number; utilidad: number }; sinTarifa: string[]; ivaPct: number; ivaPayoutPct?: number };

function Rentabilidad({ datos, ambito, periodoLabel }: Readonly<{ datos?: DatosRent; ambito: string; periodoLabel: string }>) {
  const t = datos?.totales;
  const filas = datos?.filas ?? [];
  const pctTxt = (v: number) => `${v.toLocaleString('es-CO', { maximumFractionDigits: 2 })}%`;
  const ivaDe = (f: FilaRent) => (f.canal === 'retiros' ? datos?.ivaPayoutPct : datos?.ivaPct) ?? 0;
  const tarifaTxt = (f: FilaRent) => (f.tarifa ? `${pctTxt(f.tarifa.pct)} + ${fmt(f.tarifa.fija)}${ivaDe(f) ? ` + IVA ${pctTxt(ivaDe(f))}` : ''}` : 'Sin tarifa');
  const margen = t && t.valor > 0 ? (t.utilidad / t.valor) * 100 : 0;
  const color = (v: number | null) => (v === null ? 'var(--adm-muted)' : v >= 0 ? GREEN : RED);
  return (
    <Panel>
      <PanelTitle title="Rentabilidad" sub={`${ambito} · ${periodoLabel} · comisión de TrendPay menos lo que cobra Kushki`}
        action={<LinkPill href="/admin/comisiones">Tarifas de Kushki →</LinkPill>} />
      <div className="adm-dash-4" style={{ gap: 12, padding: '14px 20px 6px' }}>
        {[
          { l: 'Valor total cobrado', v: fmt(t?.valor ?? 0), s: `${(t?.operaciones ?? 0).toLocaleString('es-CO')} cobros`, c: 'var(--adm-text)' },
          { l: 'Comisión de TrendPay', v: fmt(t?.comision ?? 0), s: 'Lo que pagan los clientes', c: ACCENT_L },
          { l: 'Lo que cobra Kushki', v: fmt(t?.costo ?? 0), s: datos?.sinTarifa.length ? 'Faltan tarifas (abajo)' : 'Según sus tarifas', c: AMBER },
          { l: 'Rentabilidad', v: fmt(t?.utilidad ?? 0), s: `${pctTxt(Math.round(margen * 100) / 100)} del valor cobrado`, c: color(t?.utilidad ?? 0) },
        ].map((k) => (
          <div key={k.l} style={{ background: 'rgba(var(--adm-fg-rgb),.03)', border: '1px solid rgba(242,106,27,.15)', borderRadius: 12, padding: '12px 14px' }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--adm-muted)', textTransform: 'uppercase', letterSpacing: '.4px' }}>{k.l}</div>
            <div style={{ fontSize: 22, fontWeight: 900, color: k.c, margin: '4px 0 2px' }}>{k.v}</div>
            <div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>{k.s}</div>
          </div>
        ))}
      </div>
      <div style={{ paddingTop: 6 }}>
        <Table headers={['Canal', 'Operaciones', 'Valor', 'Comisión TrendPay', 'Tarifa Kushki', 'Cobra Kushki', 'Rentabilidad']}>
          {filas.length === 0 ? (
            <Tr><Td style={{ textAlign: 'center', padding: 24, color: 'rgba(var(--adm-fg-rgb),.3)' }} colSpan={7}>Sin operaciones en este periodo</Td></Tr>
          ) : filas.map((f) => (
            <Tr key={f.canal}>
              <Td style={{ fontSize: 12, fontWeight: 600 }}>{f.etiqueta}</Td>
              <Td style={{ fontSize: 12 }}>{f.operaciones.toLocaleString('es-CO')}</Td>
              <Td style={{ fontSize: 12 }}>{fmt(f.valor)}</Td>
              <Td style={{ fontSize: 12, color: ACCENT_L, fontWeight: 600 }}>{fmt(f.comision)}</Td>
              <Td style={{ fontSize: 11, color: 'var(--adm-muted)', whiteSpace: 'nowrap' }}>{tarifaTxt(f)}</Td>
              <Td style={{ fontSize: 12, color: AMBER, fontWeight: 600 }}>{f.costo === null ? '—' : fmt(f.costo)}</Td>
              <Td style={{ fontSize: 12, fontWeight: 700, color: color(f.utilidad) }}>{f.utilidad === null ? 'Falta tarifa' : fmt(f.utilidad)}</Td>
            </Tr>
          ))}
        </Table>
      </div>
      {!!datos?.sinTarifa.length && (
        <p style={{ margin: 0, padding: '10px 20px 14px', fontSize: 12, color: AMBER }}>
          Falta la tarifa de Kushki para: {datos.sinTarifa.join(', ')}. Su costo no está en el total; agrégala en Admin → Comisiones.
        </p>
      )}
    </Panel>
  );
}
