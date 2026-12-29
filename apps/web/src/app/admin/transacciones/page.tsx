'use client';
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Table, Tr, Td, StatusBadge, Btn, fmt, fmtDate, fmtFecha } from '@/components/admin/ui';
import { Download, FileSpreadsheet, Search, SlidersHorizontal, X } from 'lucide-react';
import { ClientePago } from '@/components/ClientePago';
import { downloadCsv } from '@/lib/exportCsv';
import { AYUDA_BUSQUEDA } from '@/lib/buscarTransacciones';

const TIPOS = [
  ['qr', 'Cobros QR'], ['datafono', 'Datáfonos'], ['web', 'Página web'], ['smartlink', 'Smartlinks'],
  ['consigna', 'PSE y tarjeta en línea'], ['retiro', 'Retiros'], ['envio', 'Envíos'], ['reembolso', 'Reembolsos'],
] as const;
const ESTADOS = [['exitosa', 'Exitosas'], ['rechazada', 'Rechazadas'], ['pendiente', 'Pendientes']] as const;

interface FiltrosTx { desde: string; hasta: string; tipos: string[]; estados: string[] }
const SIN_FILTROS: FiltrosTx = { desde: '', hasta: '', tipos: [], estados: [] };
const EN_PANTALLA = 300;

// El día de hoy (o de hace `atras` días) en Colombia, como AAAA-MM-DD
const dia = (atras = 0) => new Date(Date.now() - (5 * 60 + atras * 24 * 60) * 60_000).toISOString().slice(0, 10);
const ATAJOS = [
  { nombre: 'Hoy', desde: () => dia(), hasta: () => dia() },
  { nombre: 'Ayer', desde: () => dia(1), hasta: () => dia(1) },
  { nombre: 'Últimos 7 días', desde: () => dia(6), hasta: () => dia() },
  { nombre: 'Este mes', desde: () => `${dia().slice(0, 8)}01`, hasta: () => dia() },
];
const fechaCorta = (f: string) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function textoFechas({ desde, hasta }: FiltrosTx): string {
  if (desde && hasta) return desde === hasta ? fechaCorta(desde) : `${fechaCorta(desde)} a ${fechaCorta(hasta)}`;
  return desde ? `Desde ${fechaCorta(desde)}` : `Hasta ${fechaCorta(hasta)}`;
}

const alternar = (lista: string[], clave: string) => (lista.includes(clave) ? lista.filter((c) => c !== clave) : [...lista, clave]);

// Varias opciones a la vez; sin ninguna marcada se muestran todas
function Varias({ nombre, opciones, activas, onCambiar }: Readonly<{ nombre: string; opciones: readonly (readonly [string, string])[]; activas: string[]; onCambiar: (l: string[]) => void }>) {
  return (
    <div className="tp-opciones" role="group" aria-label={nombre}>
      <span>{nombre}</span>
      <div>
        <button type="button" aria-pressed={activas.length === 0} onClick={() => onCambiar([])}>Todos</button>
        {opciones.map(([clave, etiqueta]) => <button key={clave} type="button" aria-pressed={activas.includes(clave)} onClick={() => onCambiar(alternar(activas, clave))}>{etiqueta}</button>)}
      </div>
    </div>
  );
}

export default function TransaccionesPage() {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState<FiltrosTx>(SIN_FILTROS);
  const [search, setSearch] = useState('');
  const [exportando, setExportando] = useState(false);
  const [errorExportar, setErrorExportar] = useState('');
  // La búsqueda la hace el servidor sobre TODAS las transacciones (por número, ticket de Kushki, usuario o valor exacto);
  // se espera a que se deje de escribir
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);

  const alReves = !!f.desde && !!f.hasta && f.desde > f.hasta;
  // Los filtros también los aplica el servidor. intentos=1 suma los cobros rechazados y pendientes, que no movieron plata
  const params = {
    intentos: 1, q: q || undefined, desde: f.desde || undefined, hasta: f.hasta || undefined,
    tipo: f.tipos.join(',') || undefined, estado: f.estados.join(',') || undefined,
  };
  const { data, isLoading, isError, isPlaceholderData } = useQuery({
    queryKey: ['admin-transactions', params],
    queryFn: () => adminApi.transactions({ ...params, limit: EN_PANTALLA }),
    select: d => d.data,
    enabled: !alReves,
    placeholderData: keepPreviousData,
  });

  const txs: any[] = alReves ? [] : data?.transacciones || [];
  const total: number = alReves ? 0 : data?.total ?? txs.length;
  const cambiar = (c: Partial<FiltrosTx>) => setF((v) => ({ ...v, ...c }));

  const puestos = [
    ...(f.desde || f.hasta ? [{ clave: 'fechas', texto: textoFechas(f), quitar: () => cambiar({ desde: '', hasta: '' }) }] : []),
    ...TIPOS.filter(([c]) => f.tipos.includes(c)).map(([c, texto]) => ({ clave: c, texto, quitar: () => cambiar({ tipos: alternar(f.tipos, c) }) })),
    ...ESTADOS.filter(([c]) => f.estados.includes(c)).map(([c, texto]) => ({ clave: c, texto, quitar: () => cambiar({ estados: alternar(f.estados, c) }) })),
  ];

  // Se exporta todo lo que cumple los filtros, no solo lo que se ve en pantalla
  async function exportarCsv() {
    setExportando(true); setErrorExportar('');
    try {
      const { data: todo } = await adminApi.transactions({ ...params, limit: 10_000 });
      downloadCsv('transacciones', ['Referencia', 'Ticket', 'Descripción', 'Usuario', 'Valor', 'Monto', 'Comisión', 'Estado', 'Motivo', 'Fecha', 'Cliente', 'Documento', 'Correo', 'Teléfono', 'Banco', 'CUS / aprobación'],
        todo.transacciones.map((t: any) => [t.codigo || '', t.ticket || '', t.descripcion || '', t.usuario_nombre || '', t.monto_bruto || 0, t.monto_neto || 0, t.comision_valor || 0, t.status || '', t.motivo || '', fmtDate(t.created_at), t.cliente?.nombre || '', t.cliente?.documento || '', t.cliente?.correo || '', t.cliente?.telefono || '', t.cliente?.banco || '', t.cliente?.cus || t.cliente?.aprobacion || '']));
      if (todo.total > todo.transacciones.length) setErrorExportar(`El archivo trae las ${todo.transacciones.length.toLocaleString('es-CO')} más recientes de ${todo.total.toLocaleString('es-CO')}. Acorta las fechas para bajar el resto.`);
    } catch { setErrorExportar('No se pudo descargar el archivo. Inténtalo de nuevo.'); }
    setExportando(false);
  }

  let vacio = '';
  if (alReves) vacio = 'La fecha inicial debe ser anterior a la final';
  else if (isLoading) vacio = 'Cargando…';
  else if (isError) vacio = 'No se pudieron cargar las transacciones';
  else if (txs.length === 0) vacio = puestos.length || q ? 'Ninguna transacción cumple esos filtros' : 'Sin transacciones';

  const rows = vacio ? <Tr><Td className="adm-vacio" colSpan={8}>{vacio}</Td></Tr> : txs.map((t:any) => (
    <Tr key={t.id}>
      <Td className="adm-mono">{(t.codigo||'—').slice(0,16)}{t.ticket && <small>Ticket {t.ticket}</small>}</Td>
      <Td className="adm-corte">{t.descripcion}{t.motivo && <small>{t.motivo}</small>}</Td>
      <Td>{t.usuario_nombre||'—'}</Td>
      <Td><ClientePago cliente={t.cliente} /></Td>
      <Td className="adm-monto"><span className={/^rechazad/.test(t.status) ? 'tp-monto-rechazado' : undefined}>{!t.sin_movimiento && Number.parseFloat(t.monto_neto)>0?'+':''}{fmt((t.sin_movimiento ? t.monto_bruto : t.monto_neto)||0)}</span></Td>
      <Td>{fmt(t.comision_valor||0)}{t.comision_valor > 0 && t.comision_pct != null ? <small>{Number(t.comision_pct)}%</small> : null}</Td>
      <Td><StatusBadge status={t.status} /></Td>
      <Td className="adm-gris adm-nowrap">{fmtFecha(t.created_at)}</Td>
    </Tr>
  ));

  return (
    <Panel>
      <PanelHeader title={`${total.toLocaleString('es-CO')} ${total === 1 ? 'transacción' : 'transacciones'}`}
        actions={
          <>
            <div className="adm-buscar">
              <Search size={16} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder={AYUDA_BUSQUEDA} aria-label="Buscar transacciones" style={{ width: 320 }} />
            </div>
            <button type="button" className={`adm-btn adm-btn-${puestos.length ? 'default' : 'ghost'}`} aria-expanded={abierto} aria-controls="filtros-tx" onClick={() => setAbierto(!abierto)}>
              <SlidersHorizontal size={16} /> Filtros{puestos.length > 0 && ` (${puestos.length})`}
            </button>
            <Btn variant="ghost" onClick={exportarCsv} disabled={exportando || alReves}><Download size={16} /> CSV</Btn>
            <Btn variant="ghost" onClick={exportarCsv} disabled={exportando || alReves}><FileSpreadsheet size={16} /> Excel</Btn>
          </>
        }
      />

      {abierto && (
        <div id="filtros-tx" className="adm-filtros adm-filtros-tx">
          <div className="tp-opciones" role="group" aria-label="Fechas">
            <span>Fechas</span>
            <div>
              <label>Desde <input type="date" value={f.desde} max={f.hasta || undefined} onChange={(e) => cambiar({ desde: e.target.value })} /></label>
              <label>Hasta <input type="date" value={f.hasta} min={f.desde || undefined} onChange={(e) => cambiar({ hasta: e.target.value })} /></label>
              {ATAJOS.map((a) => <button key={a.nombre} type="button" aria-pressed={f.desde === a.desde() && f.hasta === a.hasta()} onClick={() => cambiar({ desde: a.desde(), hasta: a.hasta() })}>{a.nombre}</button>)}
            </div>
          </div>
          <Varias nombre="Tipo" opciones={TIPOS} activas={f.tipos} onCambiar={(tipos) => cambiar({ tipos })} />
          <Varias nombre="Estado" opciones={ESTADOS} activas={f.estados} onCambiar={(estados) => cambiar({ estados })} />
        </div>
      )}

      {puestos.length > 0 && (
        <div className="adm-filtros adm-puestos">
          {puestos.map((p) => <button key={p.clave} type="button" onClick={p.quitar} aria-label={`Quitar filtro ${p.texto}`}>{p.texto}<X size={14} /></button>)}
          <button type="button" className="adm-puestos-limpiar" onClick={() => setF(SIN_FILTROS)}>Quitar todos</button>
        </div>
      )}
      {errorExportar && <p className="adm-filtros adm-gris" role="status">{errorExportar}</p>}

      <div style={{ opacity: isPlaceholderData ? .5 : 1 }}>
        <Table headers={['Referencia','Descripción','Usuario','Cliente','Monto','Comisión','Estado','Fecha']} numericas={['Monto','Comisión']}>
          {rows}
        </Table>
      </div>
      {total > txs.length && txs.length > 0 && <p className="adm-filtros adm-gris" style={{ paddingTop: 12 }}>Se ven las {txs.length} más recientes de {total.toLocaleString('es-CO')}. Usa los filtros para acotar, o descarga el archivo.</p>}
    </Panel>
  );
}
