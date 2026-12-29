'use client';
import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Plus, Eye, Link2, Copy, Check, X, FileText, ExternalLink, Trash2 } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Filtros, Panel, PanelHeader, Table, Tr, Td, StatusBadge, Btn, Modal, Input, fmtFecha } from '@/components/admin/ui';

const FILTROS = [
  { etiqueta: 'Todas', clave: '' },
  { etiqueta: 'Por revisar', clave: 'en_revision' },
  { etiqueta: 'Invitadas', clave: 'invitada' },
  { etiqueta: 'Con correcciones', clave: 'requiere_correccion' },
  { etiqueta: 'Docs aprobados', clave: 'aprobada' },
  { etiqueta: 'Completadas', clave: 'completada' },
  { etiqueta: 'Rechazadas', clave: 'rechazada' },
];

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const VACIO = { razonSocial: '', nit: '', contactoNombre: '', contactoCorreo: '' };

const mensajeError = (e: any, def: string) => e.response?.data?.mensaje || def;

export default function VinculacionesPage() {
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState('');
  const [nueva, setNueva] = useState(false);
  const [form, setForm] = useState(VACIO);
  const [enlace, setEnlace] = useState<{ url: string; correoEnviado: boolean } | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [rechazando, setRechazando] = useState<{ tipo: string; motivo: string } | null>(null);
  const [decision, setDecision] = useState<{ tipo: 'solicitar_correccion' | 'rechazar'; mensaje: string } | null>(null);
  const [rechazoContrato, setRechazoContrato] = useState<string | null>(null);
  const contratoInput = useRef<HTMLInputElement>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-vinculaciones'],
    queryFn: () => adminApi.vinculaciones(),
    select: d => d.data,
  });
  const lista: any[] = (data?.vinculaciones || []).filter((v: any) => !filtro || v.estado === filtro);

  const detalle = useQuery({
    queryKey: ['admin-vinculacion', abierta],
    queryFn: () => adminApi.vinculacion(abierta as string),
    select: d => d.data,
    enabled: !!abierta,
  });
  const sol = detalle.data?.vinculacion;
  const documentos: any[] = detalle.data?.documentos || [];
  const contrato = detalle.data?.contrato;

  function refrescar() {
    void qc.invalidateQueries({ queryKey: ['admin-vinculaciones'] });
    void qc.invalidateQueries({ queryKey: ['admin-vinculacion'] });
  }

  // Eliminar una solicitud (y todos sus documentos). Irreversible: se pide confirmación, y una solicitud en revisión pide una segunda.
  const eliminarMut = useMutation({
    mutationFn: ({ id, enRevision }: { id: string; enRevision: boolean }) => adminApi.eliminarVinculacion(id, enRevision),
    onSuccess: () => { refrescar(); toast.success('Solicitud eliminada'); },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo eliminar la solicitud')),
  });
  function eliminarSolicitud(v: any) {
    const docs = v.documentosSubidos ?? 0;
    const base = `¿Eliminar la solicitud de ${v.razonSocial}${v.nit ? ` (NIT ${v.nit})` : ''}?\n\nSe borran también todos sus documentos. Esta acción no se puede deshacer.`;
    if (!window.confirm(base)) return;
    const enRevision = v.estado === 'en_revision';
    if (enRevision && !window.confirm(`ATENCIÓN: esta solicitud está EN REVISIÓN${docs ? ` con ${docs} documentos cargados` : ''}. Pueden ser documentos reales de un cliente.\n\n¿Seguro que quieres eliminarla definitivamente?`)) return;
    eliminarMut.mutate({ id: v.id, enRevision });
  }

  const crearMut = useMutation({
    mutationFn: () => adminApi.crearVinculacion({ ...form, nit: form.nit || undefined }),
    onSuccess: ({ data: res }) => {
      refrescar();
      setEnlace({ url: res.enlace, correoEnviado: res.correoEnviado });
      toast.success(res.correoEnviado ? 'Invitación enviada por correo' : 'Solicitud creada');
    },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo crear la solicitud')),
  });

  const enlaceMut = useMutation({
    mutationFn: (id: string) => adminApi.enlaceVinculacion(id),
    onSuccess: ({ data: res }) => {
      setNueva(true);
      setEnlace({ url: res.enlace, correoEnviado: res.correoEnviado });
      toast.success(res.correoEnviado ? 'Enlace reenviado al cliente por correo' : 'No se pudo enviar el correo: copia el enlace y envíaselo');
    },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo generar el enlace')),
  });

  const docMut = useMutation({
    mutationFn: (a: { tipo: string; estado: 'aprobado' | 'rechazado'; motivo?: string }) => adminApi.revisarDocVinculacion(abierta as string, a.tipo, { estado: a.estado, motivo: a.motivo }),
    onSuccess: () => { refrescar(); setRechazando(null); },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo guardar la revisión')),
  });

  const decisionMut = useMutation({
    mutationFn: (a: { decision: 'aprobar' | 'solicitar_correccion' | 'rechazar'; mensaje?: string }) => adminApi.decidirVinculacion(abierta as string, a),
    onSuccess: ({ data: res }) => {
      refrescar();
      setDecision(null);
      const avisoCorreo = res.correoEnviado ? 'Se avisó al cliente por correo' : 'No se pudo enviar el correo: avísale tú';
      toast.success(`Solicitud ${{ aprobada: 'aprobada', requiere_correccion: 'devuelta con correcciones', rechazada: 'rechazada' }[res.estado as string] ?? 'actualizada'}. ${avisoCorreo}`);
      if (res.enlace) { setEnlace({ url: res.enlace, correoEnviado: res.correoEnviado }); setNueva(true); setAbierta(null); }
    },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo registrar la decisión')),
  });

  const contratoMut = useMutation({
    mutationFn: (archivo: File) => adminApi.enviarContrato(abierta as string, archivo),
    onSuccess: ({ data: res }) => {
      refrescar();
      setEnlace({ url: res.enlace, correoEnviado: res.correoEnviado });
      setNueva(true);
      toast.success(res.correoEnviado ? 'Contrato enviado al cliente por correo' : 'Contrato cargado: envía el enlace al cliente');
    },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo enviar el contrato')),
  });

  const revisarContratoMut = useMutation({
    mutationFn: (a: { decision: 'aprobar' | 'rechazar'; motivo?: string }) => adminApi.revisarContrato(abierta as string, a),
    onSuccess: ({ data: res }, vars) => {
      refrescar();
      setRechazoContrato(null);
      toast.success(vars.decision === 'aprobar' ? 'Contrato aprobado: vinculación completada' : 'Contrato devuelto al cliente para corregir');
      if (res.enlace) { setEnlace({ url: res.enlace, correoEnviado: res.correoEnviado }); setNueva(true); }
    },
    onError: (e: any) => toast.error(mensajeError(e, 'No se pudo registrar la revisión del contrato')),
  });

  async function verArchivo(tipo: string) {
    const ventana = window.open('about:blank', '_blank');
    try {
      const { data: res } = await adminApi.archivoVinculacion(abierta as string, tipo);
      // En el almacenamiento propio la dirección es relativa al API; en S3/R2 ya es absoluta
      const destino = res.url.startsWith('/') ? `${API_URL}${res.url}` : res.url;
      if (ventana) { ventana.opener = null; ventana.location.href = destino; }
    } catch (e: any) {
      ventana?.close();
      toast.error(mensajeError(e, 'No se pudo abrir el documento'));
    }
  }

  async function copiar(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch { toast.error('No se pudo copiar; selecciona el enlace y cópialo a mano'); }
  }

  function cerrarNueva() { setNueva(false); setEnlace(null); setForm(VACIO); setCopiado(false); }

  const formValido = form.razonSocial.trim().length >= 2 && form.contactoNombre.trim().length >= 2 && /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(form.contactoCorreo.trim());
  const puedeAprobar = documentos.length > 0 && documentos.filter(d => d.requerido).every(d => d.estado === 'aprobado');
  const hayRechazados = documentos.some(d => d.estado === 'rechazado');
  const enRevision = sol?.estado === 'en_revision';

  return (
    <div>
      <Panel>
        <PanelHeader title={`${lista.length} solicitud${lista.length === 1 ? '' : 'es'}`}
          actions={<Btn variant="primary" onClick={() => setNueva(true)}><Plus size={16} /> Nueva vinculación</Btn>} />
        <div className="adm-filtros">
          <Filtros nombre="Estado de la solicitud" activa={filtro} onElegir={setFiltro} opciones={FILTROS} />
        </div>
        <Table headers={['Empresa', 'Contacto', 'Estado', 'Documentos', 'Enviada', 'Acciones']}>
          {isLoading && <Tr><Td className="adm-vacio" colSpan={6}>Cargando…</Td></Tr>}
          {!isLoading && lista.length === 0 && (
            <Tr><Td className="adm-vacio" colSpan={6}>Aún no hay solicitudes. Crea la primera con “Nueva vinculación”.</Td></Tr>
          )}
          {lista.map((v: any) => (
            <Tr key={v.id}>
              <Td><strong>{v.razonSocial}</strong>{v.nit && <small>NIT {v.nit}</small>}</Td>
              <Td>{v.contactoNombre}<small>{v.contactoCorreo}</small></Td>
              <Td>
                <StatusBadge status={v.estado} />
                {v.estado === 'aprobada' && v.contratoEstado !== 'ninguno' && <small>Contrato: {{ enviado:'esperando firma', firmado:'por validar', rechazado:'devuelto' }[v.contratoEstado as string] ?? v.contratoEstado}</small>}
              </Td>
              <Td>
                <div className="adm-barra adm-barra-acento adm-barra-tabla">
                  <i><b style={{ transform: `scaleX(${v.documentosTotales ? v.documentosSubidos / v.documentosTotales : 0})` }} /></i>
                  <small>{v.documentosSubidos}/{v.documentosTotales} cargados · {v.documentosAprobados} aprobados</small>
                </div>
              </Td>
              <Td className="adm-gris adm-nowrap">{v.enviadaAt ? fmtFecha(v.enviadaAt) : '—'}</Td>
              <Td>
                <div className="adm-acciones">
                  <Btn variant={v.estado === 'en_revision' ? 'primary' : 'ghost'} title="Abrir y revisar" onClick={() => setAbierta(v.id)}><Eye size={16} /></Btn>
                  {(v.estado === 'invitada' || v.estado === 'requiere_correccion' || (v.estado === 'aprobada' && (v.contratoEstado === 'enviado' || v.contratoEstado === 'rechazado'))) && (
                    <Btn variant="ghost" title="Reenviar el enlace al cliente por correo" disabled={enlaceMut.isPending} onClick={() => enlaceMut.mutate(v.id)}><Link2 size={16} /></Btn>
                  )}
                  <Btn variant="danger" title="Eliminar la solicitud y sus documentos" disabled={eliminarMut.isPending} onClick={() => eliminarSolicitud(v)}><Trash2 size={16} /></Btn>
                </div>
              </Td>
            </Tr>
          ))}
        </Table>
      </Panel>

      {/* Nueva vinculación / enlace generado */}
      <Modal open={nueva} onClose={cerrarNueva} title={enlace ? 'Enlace de vinculación' : 'Nueva vinculación'}>
        {enlace ? (
          <div>
            <p className="adm-nota">
              {enlace.correoEnviado ? 'Enviamos el enlace por correo al cliente. También puedes copiarlo y compartirlo tú.' : 'No se pudo enviar el correo automático. Copia el enlace y envíaselo al cliente.'}
            </p>
            <div className="adm-elegida">
              <code style={{ wordBreak:'break-all' }}>{enlace.url}</code>
              <Btn variant="ghost" title="Copiar enlace" onClick={() => copiar(enlace.url)}>{copiado ? <Check size={16} /> : <Copy size={16} />}</Btn>
            </div>
            <p className="adm-suave" style={{ margin:'12px 0 16px' }}>Este es el enlace del cliente y es el mismo durante todo el proceso. Puedes volver a copiarlo cuando quieras desde la solicitud.</p>
            <Btn variant="primary" style={{ width:'100%' }} onClick={cerrarNueva}>Listo</Btn>
          </div>
        ) : (
          <div>
            <Input label="Razón social" value={form.razonSocial} onChange={e => setForm(p => ({ ...p, razonSocial: e.target.value }))} />
            <Input label="NIT (opcional)" value={form.nit} onChange={e => setForm(p => ({ ...p, nit: e.target.value }))} />
            <Input label="Nombre del contacto" value={form.contactoNombre} onChange={e => setForm(p => ({ ...p, contactoNombre: e.target.value }))} />
            <Input label="Correo del contacto" type="email" value={form.contactoCorreo} onChange={e => setForm(p => ({ ...p, contactoCorreo: e.target.value }))} />
            <Btn variant="primary" style={{ width:'100%' }} disabled={!formValido || crearMut.isPending} onClick={() => crearMut.mutate()}>
              {crearMut.isPending ? 'Creando…' : 'Crear y enviar invitación'}
            </Btn>
          </div>
        )}
      </Modal>

      {/* Revisión */}
      <Modal open={!!abierta} onClose={() => { setAbierta(null); setRechazando(null); setDecision(null); }} title={sol ? sol.razonSocial : 'Solicitud'} wide>
        {sol && (
          <div>
            <div className="adm-barra-sup" style={{ marginBottom:16 }}>
              <div className="adm-suave">{sol.contactoNombre} · {sol.contactoCorreo}{sol.nit ? ` · NIT ${sol.nit}` : ''}</div>
              <div style={{ alignItems:'center' }}>
                {detalle.data?.enlace && (
                  <Btn variant="ghost" title="Copiar el enlace del cliente" onClick={() => copiar(detalle.data.enlace)}>
                    {copiado ? <Check size={16} /> : <Copy size={16} />} Copiar enlace
                  </Btn>
                )}
                <StatusBadge status={sol.estado} />
              </div>
            </div>
            {sol.mensaje && <div className="adm-caja" style={{ marginBottom:16 }}>Mensaje al cliente: {sol.mensaje}</div>}

            <div>
              {documentos.map(d => (
                <div key={d.tipo} className="adm-caja">
                  <div className="adm-documento">
                    <div>
                      <strong>{d.nombre}</strong>
                      <span className="adm-sub">
                        {d.subido ? `${d.nombreOriginal}${d.fechaExpedicion ? ` · ${d.etiquetaFecha?.toLowerCase()}: ${d.fechaExpedicion}` : ''}` : 'El cliente aún no lo carga'}
                      </span>
                    </div>
                    {d.subido && <StatusBadge status={d.estado === 'pendiente' ? 'pendiente' : d.estado} />}
                    {d.subido && (
                      <div className="adm-acciones">
                        <Btn variant="ghost" title="Ver documento" onClick={() => verArchivo(d.tipo)}><ExternalLink size={16} /></Btn>
                        {enRevision && d.estado !== 'aprobado' && (
                          <Btn variant="default" title="Aprobar documento" disabled={docMut.isPending} onClick={() => docMut.mutate({ tipo: d.tipo, estado: 'aprobado' })}><Check size={16} /></Btn>
                        )}
                        {enRevision && d.estado !== 'rechazado' && (
                          <Btn variant="danger" title="Rechazar documento" onClick={() => setRechazando({ tipo: d.tipo, motivo: '' })}><X size={14} /></Btn>
                        )}
                      </div>
                    )}
                  </div>
                  {d.estado === 'rechazado' && d.motivo && <div className="tp-danger">Motivo: {d.motivo}</div>}
                  {rechazando && rechazando.tipo === d.tipo && (
                    <div className="adm-corregir">
                      <div><Input label="Qué debe corregir el cliente" value={rechazando.motivo} onChange={e => setRechazando({ tipo: d.tipo, motivo: e.target.value })} /></div>
                      <Btn variant="danger" disabled={!rechazando.motivo.trim() || docMut.isPending} onClick={() => docMut.mutate({ tipo: d.tipo, estado: 'rechazado', motivo: rechazando.motivo.trim() })}>Rechazar</Btn>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {(sol.estado === 'aprobada' || sol.estado === 'completada') && contrato && (
              <div className="adm-seccion">
                <div className="adm-filas-botones" style={{ alignItems:'center', marginBottom:8 }}>
                  <strong>Contrato</strong>
                  <StatusBadge status={contrato.estado} />
                </div>

                {contrato.enviado && <div className="adm-suave">Enviado: {contrato.enviado.nombre}</div>}
                {contrato.firmado && <div className="adm-suave">Firmado por el cliente: {contrato.firmado.nombre}</div>}
                {contrato.estado === 'rechazado' && contrato.motivo && <div className="tp-danger">Devuelto al cliente: {contrato.motivo}</div>}
                {contrato.estado === 'enviado' && <div className="adm-suave">Esperando que el cliente suba el contrato firmado.</div>}

                <input ref={contratoInput} type="file" accept="application/pdf" hidden
                  onChange={e => { const f = e.target.files?.[0]; if (f) contratoMut.mutate(f); if (contratoInput.current) contratoInput.current.value = ''; }} />
                <div className="adm-filas-botones" style={{ marginTop:12 }}>
                  {sol.estado === 'aprobada' && (contrato.estado === 'ninguno' || contrato.estado === 'enviado') && (
                    <Btn variant="primary" disabled={contratoMut.isPending} onClick={() => contratoInput.current?.click()}>
                      <FileText size={16} /> {contratoMut.isPending ? 'Enviando…' : contrato.estado === 'ninguno' ? 'Subir y enviar contrato (PDF)' : 'Reemplazar contrato'}
                    </Btn>
                  )}
                  {contrato.enviado && <Btn variant="ghost" onClick={() => verArchivo('contrato')}><ExternalLink size={16} /> Ver contrato</Btn>}
                  {contrato.firmado && <Btn variant="ghost" onClick={() => verArchivo('contrato_firmado')}><ExternalLink size={16} /> Ver contrato firmado</Btn>}
                </div>

                {contrato.estado === 'firmado' && (
                  rechazoContrato === null ? (
                    <div className="adm-filas-botones" style={{ marginTop:12 }}>
                      <Btn variant="primary" disabled={revisarContratoMut.isPending} onClick={() => revisarContratoMut.mutate({ decision: 'aprobar' })}><Check size={16} /> Aprobar contrato</Btn>
                      <Btn variant="danger" onClick={() => setRechazoContrato('')}>Devolver para corregir</Btn>
                    </div>
                  ) : (
                    <div className="adm-corregir">
                      <div><Input label="Qué debe corregir el cliente" value={rechazoContrato} onChange={e => setRechazoContrato(e.target.value)} /></div>
                      <Btn variant="ghost" onClick={() => setRechazoContrato(null)}>Cancelar</Btn>
                      <Btn variant="danger" disabled={!rechazoContrato.trim() || revisarContratoMut.isPending} onClick={() => revisarContratoMut.mutate({ decision: 'rechazar', motivo: rechazoContrato.trim() })}>Devolver</Btn>
                    </div>
                  )
                )}
              </div>
            )}

            {enRevision && (
              <div className="adm-seccion">
                {decision ? (
                  <div>
                    <Input label={decision.tipo === 'rechazar' ? 'Motivo para el cliente (obligatorio)' : 'Mensaje para el cliente (opcional)'} value={decision.mensaje} onChange={e => setDecision({ ...decision, mensaje: e.target.value })} />
                    <div className="adm-pie-botones adm-pie-botones-iguales">
                      <Btn variant="ghost" onClick={() => setDecision(null)}>Cancelar</Btn>
                      <Btn variant={decision.tipo === 'rechazar' ? 'danger' : 'primary'}
                        disabled={decisionMut.isPending || (decision.tipo === 'rechazar' && !decision.mensaje.trim())}
                        onClick={() => decisionMut.mutate({ decision: decision.tipo, mensaje: decision.mensaje.trim() || undefined })}>
                        {decision.tipo === 'rechazar' ? 'Rechazar vinculación' : 'Enviar correcciones'}
                      </Btn>
                    </div>
                  </div>
                ) : (
                  <div className="adm-filas-botones">
                    <Btn variant="primary" disabled={!puedeAprobar || decisionMut.isPending} title={puedeAprobar ? '' : 'Aprueba primero todos los documentos'} onClick={() => decisionMut.mutate({ decision: 'aprobar' })}><Check size={16} /> Aprobar vinculación</Btn>
                    <Btn variant="default" disabled={!hayRechazados} title={hayRechazados ? '' : 'Rechaza al menos un documento con su motivo'} onClick={() => setDecision({ tipo: 'solicitar_correccion', mensaje: '' })}>Pedir correcciones</Btn>
                    <Btn variant="danger" onClick={() => setDecision({ tipo: 'rechazar', mensaje: '' })}>Rechazar vinculación</Btn>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
