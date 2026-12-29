'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Etiqueta, Filtros, Franja, Panel, PanelHeader, Table, Tr, Td, StatusBadge, Btn, fmt, fmtFecha } from '@/components/admin/ui';

const FILTERS = [
  { etiqueta: 'Todos', clave: '' },
  { etiqueta: 'Pendientes', clave: 'pendiente' },
  { etiqueta: 'Completados', clave: 'completado' },
  { etiqueta: 'Rechazados', clave: 'rechazado' },
];

const ESTADOS_PAGO: Record<string, string> = { pendiente: 'Pendientes', completado: 'Completados', rechazado: 'Rechazados' };

interface Total { estado: string; cantidad: number; monto: number }

export default function PagosKushkiPage() {
  const queryClient = useQueryClient();
  const [estado, setEstado] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['admin-kushki-pagos', estado],
    queryFn: () => adminApi.kushkiPagos(estado ? { estado } : undefined),
    select: (d) => d.data,
  });

  const conciliar = useMutation({
    mutationFn: () => adminApi.kushkiConciliar(),
    onSuccess: ({ data: res }) => {
      const r = res.resumen;
      toast.success(`Conciliación: ${r.revisados} revisados · ${r.completados} acreditados · ${r.rechazados} rechazados · ${r.pendientes} siguen pendientes${r.errores ? ` · ${r.errores} con error` : ''}`);
      void queryClient.invalidateQueries({ queryKey: ['admin-kushki-pagos'] });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo conciliar'),
  });

  const avisosQ = useQuery({
    queryKey: ['admin-kushki-webhooks'],
    queryFn: () => adminApi.kushkiWebhooks(),
    select: (d) => d.data,
    refetchInterval: 15000,
  });
  const avisos: any[] = avisosQ.data?.avisos || [];

  const limpiar = useMutation({
    mutationFn: () => adminApi.kushkiLimpiarWebhooks(),
    onSuccess: ({ data: res }) => { toast.success(`Registro limpiado (${res.eliminados} avisos eliminados)`); void avisosQ.refetch(); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo limpiar el registro'),
  });

  const configQ = useMutation({
    mutationFn: () => adminApi.kushkiConfigTransferencias(),
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo consultar a Kushki'),
  });
  const procesadores: any[] = configQ.data?.data?.procesadores || [];
  const hayBreB = procesadores.some((p) => p.tipo === 'bre-b');
  const tokenBreB = useMutation({
    mutationFn: () => adminApi.kushkiProbarTokenBreB(),
    onSuccess: ({ data: r }) => (r.tokenObtenido
      ? toast.success(`Kushki entregó un token Bre-B (${r.procesador.name}, canal ${r.procesador.channel}). No se cobró nada`)
      : toast.error('Kushki respondió sin token; revisa la configuración')),
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo pedir el token Bre-B'),
  });

  // Vuelve a preguntarle a Kushki por un PSE o QR Bre-B (p. ej. uno rechazado que al cliente sí le descontaron); si está pagado, lo acredita
  const revisar = useMutation({
    mutationFn: (id: string) => adminApi.kushkiRevisarPago(id),
    onSuccess: ({ data: r }) => {
      const kushki = r.estadoKushki ? ` · Kushki dice: ${r.estadoKushki}` : '';
      if (r.antes !== 'completado' && r.ahora === 'completado') toast.success(`Kushki lo da por pagado: acreditado${r.acreditado ? ` ${fmt(r.acreditado)}` : ''}${kushki}`, { duration: 10000 });
      else toast(`Sigue ${r.ahora}${kushki}`, { duration: 10000 });
      void queryClient.invalidateQueries({ queryKey: ['admin-kushki-pagos'] });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo consultar a Kushki'),
  });

  const pagos: any[] = data?.pagos || [];
  const totales: Total[] = data?.totales || [];

  let rows: React.ReactNode;
  if (isLoading) {
    rows = <Tr><Td className="adm-vacio" colSpan={7}>Cargando…</Td></Tr>;
  } else if (pagos.length === 0) {
    rows = <Tr><Td className="adm-vacio" colSpan={7}>Sin pagos</Td></Tr>;
  } else {
    rows = pagos.map((p) => (
      <Tr key={p.id}>
        <Td className="adm-gris adm-nowrap">{fmtFecha(p.createdAt)}</Td>
        <Td>{p.usuario}<small>{p.cedula}</small></Td>
        <Td>{{ breb: 'Bre-B', pse: 'PSE', tarjeta: 'Tarjeta' }[p.metodo as string] ?? p.metodo}</Td>
        <Td className="adm-monto"><span className={p.estado === 'rechazado' ? 'tp-monto-rechazado' : undefined}>{fmt(p.monto)}</span></Td>
        <Td><StatusBadge status={p.estado} /></Td>
        <Td className="adm-mono">{p.ticketNumber || '—'}</Td>
        <Td>
          {(p.metodo === 'breb' || p.metodo === 'pse') && p.estado !== 'completado' && (
            <Btn variant="ghost" icono={<RefreshCw className={revisar.isPending && revisar.variables === p.id ? 'tp-gira' : undefined} />} disabled={revisar.isPending} onClick={() => revisar.mutate(p.id)} title="Pregunta otra vez a Kushki por este pago y lo acredita si está pagado">
              Revisar en Kushki
            </Btn>
          )}
        </Td>
      </Tr>
    ));
  }

  return (
    <div className="adm-pila">
      {totales.length > 0 && <Franja items={totales.map((t) => ({ label: ESTADOS_PAGO[t.estado] ?? t.estado, value: fmt(t.monto), nota: `${t.cantidad} pagos` }))} />}

      <Panel>
        <PanelHeader title="Pagos Kushki (tarjeta y PSE)"
          actions={
            <Btn variant="primary" disabled={conciliar.isPending} onClick={() => conciliar.mutate()}
              title="Consulta a Kushki los PSE pendientes y acredita los aprobados">
              <RefreshCw size={16} /> {conciliar.isPending ? 'Conciliando…' : 'Conciliar PSE ahora'}
            </Btn>
          }
        />
        <div className="adm-filtros">
          <Filtros nombre="Estado del pago" activa={estado} onElegir={setEstado} opciones={FILTERS} />
        </div>
        <Table headers={['Fecha', 'Usuario', 'Método', 'Monto', 'Estado', 'Ticket Kushki', '']} numericas={['Monto']}>
          {rows}
        </Table>
      </Panel>

      <Panel>
        <PanelHeader title="Comercio de TrendPay en Kushki (tarjeta, PSE y retiros)"
          actions={
            <>
              {hayBreB && (
                <Btn variant="ghost" disabled={tokenBreB.isPending} onClick={() => tokenBreB.mutate()}
                  title="Pide un token Bre-B de prueba a Kushki. No cobra ni acredita nada">
                  {tokenBreB.isPending ? 'Probando…' : 'Probar token Bre-B'}
                </Btn>
              )}
              <Btn variant="primary" disabled={configQ.isPending} onClick={() => configQ.mutate()}
                title="Consulta a Kushki qué procesadores de transferencia tiene activos tu comercio (PSE, Bre-B)">
                {configQ.isPending ? 'Consultando…' : 'Consultar a Kushki'}
              </Btn>
            </>
          } />
        <div className="adm-texto">
          {configQ.data ? (
            procesadores.length === 0
              ? 'Kushki respondió que no hay procesadores de transferencia configurados para este comercio.'
              : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {procesadores.map((p) => (
                    <div key={p.name} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                      <strong>{p.name}</strong>
                      <span>{p.currency}</span>
                      <span>
                        {{ pse: 'PSE', 'bre-b': 'Bre-B', apm: 'APM', tradicional: 'Tradicional' }[p.tipo as string] || p.tipo}
                      </span>
                      {p.canales.length > 0 && <span>Canales: {p.canales.join(', ')}</span>}
                    </div>
                  ))}
                </div>
              )
          ) : 'Pulsa el botón para ver qué tiene activo el comercio de TrendPay (el de las llaves del servidor). Los QR de Bre-B de cada cliente se administran en "Usuarios" (cada empresa tiene su Branch).'}
          {configQ.data?.data?.entorno && (
            <div className="adm-seccion">
              <div>Consultado en: <strong className="adm-mono">{configQ.data.data.entorno.urlBase}</strong></div>
              <div>
                Llave pública del servidor: {configQ.data.data.entorno.llavePublicaConfigurada
                  ? <strong className="adm-mono">{configQ.data.data.entorno.llavePublicaTermina}</strong>
                  : <strong className="tp-danger">no configurada</strong>}
                {' '}(compara con la "Public Key" de tu comercio en la consola de Kushki)
              </div>
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer' }}>Ver respuesta completa de Kushki</summary>
                <pre className="adm-pre">
                  {JSON.stringify(configQ.data.data.respuesta, null, 2)}
                </pre>
              </details>
            </div>
          )}
        </div>
      </Panel>

      <Panel>
        <PanelHeader title="Avisos de Kushki (webhooks de retiros y consignaciones)"
          actions={
            <>
              <Btn variant="ghost" disabled={limpiar.isPending || avisos.length === 0}
                onClick={() => { if (window.confirm('¿Vaciar el registro de avisos? Queda constancia en la auditoría.')) limpiar.mutate(); }}
                title="Elimina todos los avisos registrados">Limpiar registro</Btn>
              <Btn variant="ghost" onClick={() => avisosQ.refetch()} title="Actualizar"><RefreshCw size={16} /> Actualizar</Btn>
            </>
          } />
        <div className="adm-texto">
          Cada vez que Kushki llama a TrendPay para avisar el resultado de un retiro o de una consignación (Bre-B / PSE), queda aquí (incluso si se rechaza). Las de consignaciones empiezan con "Consignación ·" en el detalle. Se actualiza solo cada 15 segundos.
          {avisosQ.data && !avisosQ.data.secretoConfigurado && (
            <div className="adm-espera">Falta KUSHKI_WEBHOOK_SECRET en el servidor: todos los avisos se rechazarán.</div>
          )}
        </div>
        <Table headers={['Fecha', 'Ticket', 'Firma', 'Respuesta', 'Detalle', 'Origen']}>
          {avisos.length === 0 ? (
            <Tr><Td className="adm-vacio" colSpan={6}>
              Aún no ha llegado ninguna llamada de Kushki. Si ya hiciste retiros por ACH o pagos Bre-B y esto sigue vacío, Kushki no tiene registrada la URL del webhook de TrendPay.
            </Td></Tr>
          ) : avisos.map((a) => (
            <Tr key={a.id}>
              <Td className="adm-gris adm-nowrap">{fmtFecha(a.createdAt)}</Td>
              <Td className="adm-mono">{a.ticket || '—'}</Td>
              <Td><Etiqueta tono={a.firmaValida ? 'bien' : 'mal'}>{a.firmaValida ? 'Válida' : 'Inválida'}</Etiqueta></Td>
              <Td>{a.estadoHttp}</Td>
              <Td style={{ maxWidth: 320 }}>{a.detalle || '—'}</Td>
              <Td className="adm-mono">{a.ip || '—'}</Td>
            </Tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}
