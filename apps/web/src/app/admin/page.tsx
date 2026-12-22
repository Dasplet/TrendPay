'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Cifra, Franja, Panel, PanelHeader, Table, Tr, Td, StatusBadge, fmt, fmtFecha } from '@/components/admin/ui';
import { AlertItem, BarRow, clamp, LinkPill, type NivelAlerta } from '@/components/admin/dash';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

// Periodos que se pueden ver (los mismos que entiende el servidor)
const PERIODOS = [
  { clave: 'hoy', label: 'Hoy' }, { clave: 'ayer', label: 'Ayer' }, { clave: '7d', label: 'Últimos 7 días' }, { clave: '15d', label: 'Últimos 15 días' },
  { clave: '1m', label: 'Último mes' }, { clave: '3m', label: 'Últimos 3 meses' }, { clave: '6m', label: 'Últimos 6 meses' },
  { clave: '12m', label: 'Últimos 12 meses (año)' }, { clave: 'todo', label: 'Todas las operaciones' },
] as const;

const TIPOS = [
  { clave: 'consigna', label: 'Consignaciones' },
  { clave: 'cobro', label: 'Cobros QR' },
  { clave: 'envio', label: 'Envíos' },
  { clave: 'retiro', label: 'Retiros' },
  { clave: 'datafono', label: 'Datáfonos' },
  { clave: 'web', label: 'Página web' },
  { clave: 'smartlink', label: 'Smartlinks' },
] as const;

// Todas las consultas del dashboard se refrescan solas (tiempo real) y al volver a la pestaña
const VIVO = { refetchInterval: 15_000, refetchOnWindowFocus: true } as const;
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
    <div className="adm-grafica-dato">
      <span>{label}</span>
      {payload.map((p: any) => <div key={p.name}>{p.name}: <strong>{fmt(p.value || 0)}</strong></div>)}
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
    { metodo: 'qr', label: 'QR Bre-B', ...fila('qr'), extra: ` · aprobación ${Math.round(pct(qrOk, qrResueltos))}%` },
    { metodo: 'tarjeta', label: 'Tarjeta (datáfonos)', ...fila('datafono'), extra: '' },
    { metodo: 'linea', label: 'En línea (página web y Smartlinks)', ...fila('web', 'link'), extra: '' },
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

  const porciento = (n: number) => `${Math.round(n)}%`;
  const kpisSecundarios = [
    { label: 'Retiros enviados', value: fmt(retirosHechos.monto), nota: `${retirosHechos.cantidad} enviado${retirosHechos.cantidad === 1 ? '' : 's'} · ${retirosPend.cantidad ? `${retirosPend.cantidad} pendiente${retirosPend.cantidad === 1 ? '' : 's'} por ${fmt(retirosPend.monto)}` : 'sin retiros pendientes'}` },
    { label: 'Reembolsos', value: fmt(reembolsosMonto), nota: `${reembolsosCantidad.toLocaleString('es-CO')} reembolso${reembolsosCantidad === 1 ? '' : 's'} · ${pct(reembolsosMonto, volumen).toLocaleString('es-CO', { maximumFractionDigits: 1 })}% de lo cobrado` },
    { label: 'Pagos Kushki', value: fmt(kOk.monto), nota: `${porciento(pct(kOk.cantidad, resueltosK))} de aprobación · ${totalKushki} pagos` },
    { label: 'Clientes', value: String(clientes.length), nota: `${verificados} verificados (${porciento(pct(verificados, clientes.length))})${subcuentas ? ` · ${subcuentas} sede${subcuentas > 1 ? 's' : ''}` : ''}` },
  ];
  const totalPorTipo = porTipo.reduce((s, x) => s + x.monto, 0);

  return (
    <div className="adm-pila">
      <div className="adm-barra-sup">
        <div className="adm-suave">
          {nombreComercio ? <><strong>{nombreComercio}</strong> y sus sedes</> : 'Toda la plataforma'} · {periodoLabel} · se actualiza solo cada 15 segundos
        </div>
        <div>
          <select value={comercio} onChange={(e) => setComercio(e.target.value)} aria-label="Comercio a mostrar" className="adm-select">
            <option value="">Panel general (todos)</option>
            {comercios.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Periodo a mostrar" className="adm-select">
            {PERIODOS.map((p) => <option key={p.clave} value={p.clave}>{p.label}</option>)}
          </select>
        </div>
      </div>

      <div className="adm-cifras adm-cifras-grandes">
        <Cifra label="Volumen procesado" value={fmt(volumen)}
          nota={`${cobrosExitosos.toLocaleString('es-CO')} cobros exitosos de ${cobros.toLocaleString('es-CO')} (${porciento(pct(cobrosExitosos, cobros))})`} />
        <Cifra label="Comisiones cobradas" value={fmt(comisiones)}
          nota={`Tasa efectiva ${tasaEfectiva.toLocaleString('es-CO', { maximumFractionDigits: 1 })}% · general ${comisionPct}% + ${fmt(num(m.comision_fija))} · datáfonos ${m.comision_datafono_pct ?? 0}% + ${fmt(num(m.comision_fija))}`} />
        <Cifra label="Saldo en plataforma" value={fmt(totalSaldo)}
          nota={`${subSaldo}${netoCobrado > 0 ? ` · ${porciento(clamp(pct(totalSaldo, netoCobrado)))} de lo cobrado neto` : ''}`} />
      </div>
      <Franja items={kpisSecundarios} />

      <Rentabilidad datos={rentData} ambito={ambito} periodoLabel={periodoLabel} />

      <div className="adm-grid-1-2">
        <Panel>
          <PanelHeader title="Operaciones por tipo" sub={`${porTipo.reduce((s, t) => s + t.cantidad, 0).toLocaleString('es-CO')} operaciones · ${periodoLabel}`} />
          <div className="adm-barras">
            {porTipo.map((t) => (
              <BarRow key={t.clave} label={t.label} value={fmt(t.monto)} pct={pct(t.monto, maxTipo)} tono={t.monto > 0 && t.clave === topTipo.clave ? 'acento' : 'neutro'}
                sub={`${t.cantidad} operaciones · ${Math.round(pct(t.monto, totalPorTipo))}% del total`} />
            ))}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Volumen y comisiones" sub={`${periodoLabel} · por ${agrupadoPor[chartData?.granularidad] ?? 'día'}`} />
          <div className="adm-grafica-leyenda"><span>Volumen</span><span>Comisiones</span></div>
          <div className="adm-grafica">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={serie} margin={{ top: 12, right: 12, left: 4, bottom: 4 }}>
                <CartesianGrid vertical={false} stroke="var(--tp-linea)" />
                <XAxis dataKey="name" tick={{ fill: 'var(--adm-muted)', fontSize: 12 }} axisLine={false} tickLine={false} interval={stepX} />
                <YAxis tickFormatter={fmtAxis} tick={{ fill: 'var(--adm-muted)', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--tp-borde)' }} />
                <Area type="monotone" dataKey="vol" name="Volumen" stroke="var(--tp-acento-texto)" strokeWidth={2} fill="var(--tp-acento)" fillOpacity={0.14} connectNulls={false} />
                <Area type="monotone" dataKey="com" name="Comisiones" stroke="var(--adm-muted)" strokeWidth={2} fill="none" connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      </div>

      <div className="adm-grid-3">
        <Panel>
          <PanelHeader title="Cobros por canal" sub={`${ambito} · ${periodoLabel}`} actions={<LinkPill href="/admin/datafonos">Ver ventas</LinkPill>} />
          <div className="adm-barras">
            {canales.map((c) => (
              <BarRow key={c.metodo} label={c.label} value={fmt(c.monto)} pct={pct(c.monto, maxCanal)} tono={c.monto > 0 && c.monto === maxCanal ? 'acento' : 'neutro'}
                sub={`${c.cobros} ${c.cobros === 1 ? 'pago' : 'pagos'}${c.extra}`} />
            ))}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Estado de los pagos" sub={`Pagos Kushki · ${periodoLabel}`} />
          <div className="adm-barras">
            <BarRow label="Completados" value={porciento(pct(kOk.cantidad, totalKushki))} pct={pct(kOk.cantidad, totalKushki)} tono="acento" sub={`${kOk.cantidad} pagos · ${fmt(kOk.monto)}`} />
            <BarRow label="Pendientes" value={porciento(pct(kPend.cantidad, totalKushki))} pct={pct(kPend.cantidad, totalKushki)} sub={`${kPend.cantidad} pagos · ${fmt(kPend.monto)}`} />
            <BarRow label="Rechazados" value={porciento(pct(kRech.cantidad, totalKushki))} pct={pct(kRech.cantidad, totalKushki)} tono="mal" sub={`${kRech.cantidad} pagos`} />
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Alertas" sub="Calculadas con los datos de ahora" />
          <div className="adm-avisos">
            {alertas.map((a) => <AlertItem key={a.titulo} {...a} />)}
          </div>
        </Panel>
      </div>

      <div className="adm-grid-2-1">
        <Panel>
          <PanelHeader title="Transacciones recientes" sub={`${nombreComercio ?? 'Toda la plataforma'} · ${periodoLabel}`} actions={<LinkPill href="/admin/transacciones">Ver todas</LinkPill>} />
          <Table headers={['Referencia', 'Descripción', 'Usuario', 'Monto', 'Estado', 'Fecha']} numericas={['Monto']}>
            {txs.length === 0 ? (
              <Tr><Td className="adm-vacio" colSpan={6}>Sin transacciones en este periodo</Td></Tr>
            ) : txs.slice(0, 7).map((t) => (
              <Tr key={t.id}>
                <Td className="adm-mono">{(t.codigo || '—').slice(0, 14)}</Td>
                <Td className="adm-corte">{t.descripcion}</Td>
                <Td className="adm-gris">{(t.usuario_nombre || '—').split(' ')[0]}</Td>
                <Td className="adm-monto"><span className={/^rechazad/.test(t.status) ? 'tp-monto-rechazado' : undefined}>{fmt(t.monto_neto || 0)}</span></Td>
                <Td><StatusBadge status={t.status} /></Td>
                <Td className="adm-gris adm-nowrap">{fmtFecha(t.created_at)}</Td>
              </Tr>
            ))}
          </Table>
        </Panel>

        <Panel>
          <PanelHeader title="Saldos en plataforma" sub={`${titulares.length} billeteras · sin contar subcuentas dos veces`} />
          <div className="adm-barras">
            <div className="tp-cifra-panel tp-cifra-suelta"><strong>{fmt(totalSaldo)}</strong></div>
            {[...titulares].sort((a, b) => num(b.saldo) - num(a.saldo)).slice(0, 6).map((u, i) => (
              <BarRow key={u.id} label={u.nombre?.split(' ').slice(0, 2).join(' ') || '—'} value={fmt(num(u.saldo))} pct={pct(num(u.saldo), totalSaldo)} tono={i === 0 ? 'acento' : 'neutro'} />
            ))}
          </div>
        </Panel>
      </div>

      <Franja items={[
        { label: 'Saldo total en plataforma', value: fmt(totalSaldo) },
        { label: 'Ticket promedio', value: fmt(Math.round(ticket)) },
        { label: 'Tipo con más volumen', value: topTipo && topTipo.monto > 0 ? `${topTipo.label} (${fmt(topTipo.monto)})` : '—' },
        { label: 'Usuarios nuevos · 7 días', value: String(nuevos7d) },
      ]} />
    </div>
  );
}

// ── Rentabilidad: lo cobrado, la comisión de TrendPay, lo que cobra Kushki (según sus tarifas, en Admin → Comisiones) y lo que queda ──
type FilaRent = { canal: string; etiqueta: string; tarifa: { pct: number; fija: number } | null; operaciones: number; valor: number; comision: number; costo: number | null; utilidad: number | null };
type DatosRent = { filas: FilaRent[]; totales: { valor: number; operaciones: number; comision: number; costo: number; utilidad: number }; sinTarifa: string[]; ivaPct: number };

function Rentabilidad({ datos, ambito, periodoLabel }: Readonly<{ datos?: DatosRent; ambito: string; periodoLabel: string }>) {
  const t = datos?.totales;
  const filas = datos?.filas ?? [];
  const pctTxt = (v: number) => `${v.toLocaleString('es-CO', { maximumFractionDigits: 2 })}%`;
  const tarifaTxt = (f: FilaRent) => (f.tarifa ? `${pctTxt(f.tarifa.pct)} + ${fmt(f.tarifa.fija)}` : 'Sin tarifa');
  const margen = t && t.valor > 0 ? (t.utilidad / t.valor) * 100 : 0;
  return (
    <Panel>
      <PanelHeader title="Rentabilidad" sub={`${ambito} · ${periodoLabel} · comisión de TrendPay menos lo que cobra Kushki${datos?.ivaPct ? ` (con IVA ${datos.ivaPct}%)` : ''}`}
        actions={<LinkPill href="/admin/comisiones">Tarifas de Kushki</LinkPill>} />
      <Franja dentro items={[
        { label: 'Valor total cobrado', value: fmt(t?.valor ?? 0), nota: `${(t?.operaciones ?? 0).toLocaleString('es-CO')} cobros` },
        { label: 'Comisión de TrendPay', value: fmt(t?.comision ?? 0), nota: 'Lo que pagan los clientes' },
        { label: 'Lo que cobra Kushki', value: fmt(t?.costo ?? 0), nota: datos?.sinTarifa.length ? 'Faltan tarifas (abajo)' : 'Según sus tarifas' },
        { label: 'Rentabilidad', value: fmt(t?.utilidad ?? 0), nota: `${pctTxt(Math.round(margen * 100) / 100)} del valor cobrado`, tono: (t?.utilidad ?? 0) >= 0 ? 'bien' : 'mal' },
      ]} />
      <Table headers={['Canal', 'Operaciones', 'Valor', 'Comisión TrendPay', 'Tarifa Kushki', 'Cobra Kushki', 'Rentabilidad']} numericas={['Operaciones', 'Valor', 'Comisión TrendPay', 'Tarifa Kushki', 'Cobra Kushki', 'Rentabilidad']}>
        {filas.length === 0 ? (
          <Tr><Td className="adm-vacio" colSpan={7}>Sin operaciones en este periodo</Td></Tr>
        ) : filas.map((f) => (
          <Tr key={f.canal}>
            <Td>{f.etiqueta}</Td>
            <Td>{f.operaciones.toLocaleString('es-CO')}</Td>
            <Td>{fmt(f.valor)}</Td>
            <Td>{fmt(f.comision)}</Td>
            <Td className="adm-gris">{tarifaTxt(f)}</Td>
            <Td>{f.costo === null ? '—' : fmt(f.costo)}</Td>
            <Td className={`adm-monto ${f.utilidad === null ? 'adm-gris' : f.utilidad < 0 ? 'tp-danger' : ''}`}>{f.utilidad === null ? 'Falta tarifa' : fmt(f.utilidad)}</Td>
          </Tr>
        ))}
      </Table>
      {!!datos?.sinTarifa.length && (
        <p className="tp-nota tp-nota-pie adm-espera">
          Falta la tarifa de Kushki para: {datos.sinTarifa.join(', ')}. Su costo no está en el total; agrégala en Comisiones.
        </p>
      )}
    </Panel>
  );
}
