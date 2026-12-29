'use client';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Table, Tr, Td, StatusBadge, Btn, Modal, Input, fmt, fmtDate, fmtFecha } from '@/components/admin/ui';
import toast from 'react-hot-toast';
import { Check, X, Download, RefreshCw, FileText, Send } from 'lucide-react';
import { LimitesRetiro } from '@/components/admin/LimitesRetiro';
import { downloadCsv } from '@/lib/exportCsv';

export default function RetirosPage() {
  const qc = useQueryClient();
  const [showReject, setShowReject] = useState<any>(null);
  const [motivo, setMotivo]         = useState('');
  const [consultando, setConsultando] = useState<string | null>(null);
  const [respuestas, setRespuestas]   = useState<{ retiro: any; items: any[] } | null>(null);

  const ETAPAS: Record<string, string> = {
    init: 'Envío a Kushki',
    estado: 'Consulta de estado',
    webhook: 'Aviso de Kushki (webhook)',
    error: 'Error al enviar',
    estado_error: 'Error al consultar el estado',
  };

  async function verRespuestas(retiro: any) {
    try {
      const { data } = await adminApi.respuestasWD(retiro.id);
      setRespuestas({ retiro, items: data.respuestas || [] });
    } catch (e: any) {
      toast.error(e.response?.data?.mensaje || 'No se pudieron cargar las respuestas');
    }
  }

  const { data: pendData, isLoading: pendLoading } = useQuery({
    queryKey: ['admin-retiros-pend'],
    queryFn: () => adminApi.pending(),
    select: d => d.data,
    refetchInterval: 30000,
  });

  const { data: allData } = useQuery({
    queryKey: ['admin-retiros-all'],
    queryFn: () => adminApi.withdrawalsAll(),
    select: d => d.data,
  });

  const approveMut = useMutation({
    mutationFn: ({ id, manual }: { id: string; manual?: boolean }) => adminApi.approveWD(id, manual),
    onSuccess: (res) => { void qc.invalidateQueries({ queryKey:['admin-retiros-pend'] }); void qc.invalidateQueries({ queryKey:['admin-retiros-all'] }); toast.success(res.data?.mensaje || 'Retiro aprobado'); },
    onError: (e:any) => toast.error(e.response?.data?.mensaje || 'Error'),
  });

  const rejectMut = useMutation({
    mutationFn: ({ id, motivo }:any) => adminApi.rejectWD(id, motivo),
    onSuccess: () => { void qc.invalidateQueries({ queryKey:['admin-retiros-pend'] }); void qc.invalidateQueries({ queryKey:['admin-retiros-all'] }); toast.success('Retiro rechazado · Saldo revertido'); setShowReject(null); setMotivo(''); },
    onError: (e:any) => toast.error(e.response?.data?.mensaje || 'Error'),
  });

  const pendientes: any[] = pendData?.retiros || [];
  const ach: boolean = !!pendData?.ach;
  const procesados: any[] = (allData?.retiros || []).filter((w: any) => w.status !== 'pendiente');

  async function consultarKushki(id: string) {
    setConsultando(id);
    try {
      const { data } = await adminApi.kushkiWD(id);
      const detalle = data.responseText ? ` · ${data.responseText}` : '';
      toast(`Kushki · ticket ${data.ticket}: ${data.estadoKushki || 'SIN ESTADO'}${detalle}`, { duration: 8000 });
    } catch (e: any) {
      toast.error(e.response?.data?.mensaje || 'No se pudo consultar Kushki');
    } finally {
      setConsultando(null);
    }
  }

  function exportarCsv() {
    downloadCsv('retiros', ['Banco', 'Titular', 'Cuenta', 'Usuario', 'Concepto', 'Monto', 'Estado', 'Ticket Kushki', 'Motivo', 'Fecha'],
      procesados.map((w: any) => [w.banco_nombre || '', w.nombre_titular || '', w.numero_cuenta_masked || '', w.usuario_nombre || '', w.concepto || '', w.monto || 0, w.status || '', w.payout_ticket || '', w.notas_admin || '', fmtDate(w.created_at)]));
  }

  let pendRows: React.ReactNode;
  if (pendLoading) {
    pendRows = <Tr><Td className="adm-vacio" colSpan={7}>Cargando…</Td></Tr>;
  } else if (pendientes.length === 0) {
    pendRows = (
      <Tr><Td className="adm-vacio" colSpan={7}>
        Sin retiros pendientes · Todo al día
      </Td></Tr>
    );
  } else {
    pendRows = pendientes.map((w:any) => (
      <Tr key={w.id}>
        <Td className="adm-mono">{(w.id||'').slice(0,8)}…</Td>
        <Td><strong>{w.usuario_nombre||'—'}</strong><small>CC {w.usuario_cedula}</small></Td>
        <Td><strong>{w.banco_nombre||'—'}</strong><small>{w.tipo_cuenta}</small></Td>
        <Td>
          <dl className="adm-datos">
            <dt>Titular</dt><dd>{w.nombre_titular||'—'}</dd>
            <dt>Cédula</dt><dd>{w.cedula_titular||'—'}</dd>
            <dt>Cuenta</dt><dd><strong>{w.numero_cuenta||'—'}</strong></dd>
            {w.concepto && <><dt>Concepto</dt><dd>{w.concepto}</dd></>}
          </dl>
        </Td>
        <Td className="adm-monto">−{fmt(w.monto)}</Td>
        <Td className="adm-gris adm-nowrap">{fmtFecha(w.created_at)}</Td>
        <Td>
          <div className="adm-acciones">
            <Btn variant="primary" icono={w.ach ? <Send /> : <Check />} disabled={approveMut.isPending}
              title={w.ach ? 'El dinero sale por Kushki a esta cuenta' : 'Marca que ya hiciste la transferencia'}
              onClick={() => { if (window.confirm(`${w.ach ? '¿Enviar' : '¿Marcar como transferidos'} ${fmt(w.monto)} a ${w.nombre_titular || w.usuario_nombre} (${w.banco_nombre})?`)) approveMut.mutate({ id: w.id }); }}>{w.ach ? (w.via_branch ? 'Enviar por ACH (Branch del cliente)' : 'Enviar por ACH') : 'Transferido'}</Btn>
            {w.ach && <Btn variant="ghost" icono={<Check />} title="No sale nada por Kushki: solo lo marca como transferido" disabled={approveMut.isPending}
              onClick={() => { if (window.confirm(`¿Marcar como transferidos a mano ${fmt(w.monto)} a ${w.nombre_titular || w.usuario_nombre}?`)) approveMut.mutate({ id: w.id, manual: true }); }}>Ya lo transferí a mano</Btn>}
            <Btn variant="danger" icono={<X />} title="Devuelve el saldo a la empresa" onClick={() => { setShowReject(w); setMotivo(''); }}>Rechazar</Btn>
          </div>
        </Td>
      </Tr>
    ));
  }

  return (
    <div className="adm-pila">

      {/* Pending queue */}
      <Panel>
        <PanelHeader title={`Cola de aprobación · ${pendientes.length} pendiente${pendientes.length!==1?'s':''}`}
          sub={ach ? 'Los marcados "Enviar por ACH" salen por Kushki y el banco confirma en minutos u horas hábiles. Los demás: transfiere manualmente y marca como transferido.' : 'Para procesar: transfiere manualmente y marca como transferido.'}
        />
        <Table headers={['Referencia','Usuario','Banco destino','Datos de transferencia','Monto','Solicitado','Acciones']} numericas={['Monto']}>
          {pendRows}
        </Table>
      </Panel>

      <LimitesRetiro />

      {/* History */}
      <Panel>
        <PanelHeader title="Historial de retiros"
          actions={<Btn variant="ghost" onClick={exportarCsv}><Download size={16} /> CSV</Btn>}
        />
        <Table headers={['Banco','Titular','Cuenta','Usuario','Concepto','Monto','Estado','Ticket Kushki','Motivo','Fecha']} numericas={['Monto']}>
          {procesados.length === 0 ? (
            <Tr><Td className="adm-vacio" colSpan={10}>Sin historial aún</Td></Tr>
          ) : procesados.map((w:any) => (
            <Tr key={w.id}>
              <Td>{w.banco_nombre||'—'}</Td>
              <Td>{w.nombre_titular||'—'}</Td>
              <Td className="adm-mono">{w.numero_cuenta_masked||'****'}</Td>
              <Td>{w.usuario_nombre||'—'}</Td>
              <Td style={{ maxWidth:220, overflowWrap:'anywhere' }}>{w.concepto||'—'}</Td>
              <Td className="adm-monto"><span className={w.status === 'rechazado' ? 'tp-monto-rechazado' : undefined}>{fmt(w.monto)}</span></Td>
              <Td><StatusBadge status={w.status} /></Td>
              <Td>
                {w.payout_ticket ? (
                  <div className="adm-acciones">
                    <span className="adm-mono">{w.payout_ticket}</span>
                    <Btn variant="ghost" title="Consultar estado en Kushki" onClick={() => consultarKushki(w.id)} disabled={consultando === w.id}>
                      <RefreshCw size={16} className={consultando === w.id ? 'tp-gira' : undefined} />
                    </Btn>
                    <Btn variant="ghost" title="Ver respuestas guardadas" onClick={() => verRespuestas(w)}>
                      <FileText size={16} />
                    </Btn>
                  </div>
                ) : w.status === 'rechazado' ? (
                  <Btn variant="ghost" title="Ver respuestas guardadas (el error que devolvió Kushki)" onClick={() => verRespuestas(w)}>
                    <FileText size={16} />
                  </Btn>
                ) : '—'}
              </Td>
              <Td className="adm-gris" style={{ maxWidth:260 }}>{w.notas_admin || '—'}</Td>
              <Td className="adm-gris adm-nowrap">{fmtFecha(w.created_at)}</Td>
            </Tr>
          ))}
        </Table>
      </Panel>

      {/* Respuestas de Kushki */}
      <Modal open={!!respuestas} onClose={() => setRespuestas(null)} title="Respuestas de Kushki">
        {respuestas && (
          <div>
            <p className="adm-nota">
              Ticket <code>{respuestas.retiro.payout_ticket}</code> · {respuestas.retiro.banco_nombre} · {fmt(respuestas.retiro.monto)}
            </p>
            {respuestas.items.length === 0 ? (
              <div className="adm-vacio">Aún no hay respuestas guardadas</div>
            ) : (
              <div style={{ maxHeight:420, overflowY:'auto' }}>
                {respuestas.items.map((r: any, i: number) => (
                  <div key={`${r.etapa}-${r.fecha}-${i}`} className="adm-caja">
                    <strong className={r.etapa?.includes('error') ? 'tp-danger' : undefined}>{ETAPAS[r.etapa] || r.etapa}</strong>
                    <span className="adm-sub">{fmtFecha(r.fecha)}</span>
                    <pre className="adm-pre">{JSON.stringify(r.respuesta, null, 2)}</pre>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop:16 }}>
              <Btn variant="ghost" style={{ width:'100%' }} onClick={() => setRespuestas(null)}>Cerrar</Btn>
            </div>
          </div>
        )}
      </Modal>

      {/* Reject modal */}
      <Modal open={!!showReject} onClose={() => setShowReject(null)} title="Rechazar retiro">
        {showReject && (
          <div>
            <p className="adm-nota">
              El saldo de <strong>{fmt(showReject.monto)}</strong> será revertido a la billetera de <strong>{showReject.usuario_nombre}</strong>.
            </p>
            <Input label="Motivo del rechazo (opcional)" value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Ej. Datos bancarios incorrectos" />
            <div className="adm-pie-botones adm-pie-botones-iguales">
              <Btn variant="ghost" onClick={() => setShowReject(null)}>Cancelar</Btn>
              <Btn variant="danger" onClick={() => rejectMut.mutate({ id:showReject.id, motivo: motivo||'Rechazado por administrador' })}>
                Rechazar y devolver saldo
              </Btn>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
