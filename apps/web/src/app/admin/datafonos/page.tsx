'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, FileUp, KeyRound, Plus, RefreshCw, Smartphone } from 'lucide-react';
import { adminApi, datafonosApi } from '@/lib/api';
import { ResumenVentas } from '@/components/datafonos/ResumenVentas';
import { Panel, PanelHeader, Table, Tr, Td, Btn, Modal, Input, Select, fmt, fmtDate } from '@/components/admin/ui';

interface Terminal {
  id: string; serial: string; alias: string; modelo: string; activo: boolean;
  titularId: string; titular: string; sedeId: string | null; sede: string | null; cobros: number; virtual?: boolean;
}
interface CobroAdmin {
  id: string; estado: string; estadoTerminal: string | null; detalle: string | null; monto: number; comisionPct: number; comisionFija?: number;
  terminal: string; empresa: string; cajero: string; tipo: string; origen: string; ticketNumber: string | null; creado: string;
}
interface Empresa { userId: string; nombre: string; subcuentas: { id: string; nombre: string }[] }
interface SedeLlave { id: string; nombre: string; configurado: boolean; termina: string; terminales: number; canal: 'datafono' | 'web' }
interface EmpresaCodigo { titularId: string; nombre: string; configurado: boolean; termina: string; firma: boolean; kushkiOne?: boolean; terminales: number; sedes: SedeLlave[]; comisionPropia?: number | null }

const COLOR_ESTADO: Record<string, string> = { aprobado: '#6CC998', pendiente: '#d4a017', expirado: '#d4a017', revision: '#d4a017', reembolsando: '#d4a017', reembolsado: '#C0392B', rechazado: '#C0392B', cancelado: '#C0392B', error: '#C0392B' };
const NUEVO = { serial: '', alias: '', titularId: '', sedeId: '' };

function Etiqueta({ texto, color }: Readonly<{ texto: string; color: string }>) {
  return <span style={{ background: `${color}26`, color, padding: '3px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>{texto}</span>;
}

export default function DatafonosAdminPage() {
  const queryClient = useQueryClient();
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(NUEVO);
  const [comision, setComision] = useState<string | null>(null);
  // Conexión con Kushki por empresa: a quién se le asigna (vacío = elegir), la firma de webhooks y el Business-Code (opcional)
  const [buscar, setBuscar] = useState('');
  const [codigoModal, setCodigoModal] = useState<{ titularId: string } | null>(null);
  const [firma, setFirma] = useState('');
  const [llaveOne, setLlaveOne] = useState('');
  const [codigo, setCodigo] = useState('');
  const [canal, setCanal] = useState<'datafono' | 'web'>('datafono');
  const [canalOriginal, setCanalOriginal] = useState<'datafono' | 'web'>('datafono'); // el que ya tenía la llave, para saber si lo cambiaron

  const terminalesQ = useQuery({
    queryKey: ['admin-datafonos'],
    queryFn: () => datafonosApi.admin.terminales().then((r) => r.data as { urlPublica: boolean; urlWebhook: string | null; empresas: EmpresaCodigo[]; terminales: Terminal[] }),
  });
  const cobrosQ = useQuery({
    queryKey: ['admin-datafonos-cobros'],
    queryFn: () => datafonosApi.admin.cobros().then((r) => r.data.cobros as CobroAdmin[]),
    refetchInterval: 15_000,
  });
  const configQ = useQuery({
    queryKey: ['admin-datafonos-config'],
    queryFn: () => datafonosApi.admin.config().then((r) => r.data.comisionPct as number),
  });
  const empresasQ = useQuery({
    queryKey: ['admin-datafonos-empresas'],
    queryFn: () => adminApi.kushkiComercios({ limit: 200 }).then((r) => r.data.cuentas as Empresa[]),
  });

  const refrescar = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-datafonos'] });
    queryClient.invalidateQueries({ queryKey: ['admin-datafonos-cobros'] });
  };

  const crear = useMutation({
    mutationFn: () => datafonosApi.admin.crearTerminal({ serial: form.serial.trim(), alias: form.alias.trim(), titularId: form.titularId, sedeId: form.sedeId || null }),
    onSuccess: () => { toast.success('Datáfono registrado'); setModal(false); setForm(NUEVO); refrescar(); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo registrar el datáfono'),
  });
  const probar = useMutation({
    mutationFn: (v: { id: string; alias: string }) => datafonosApi.admin.probarTerminal(v.id).then((r) => ({ v, r: r.data })),
    onSuccess: ({ v, r }) => {
      if (r.conectado) toast.success(`${v.alias}: conectado por Kushki One${r.modelo ? ` · ${r.modelo}` : ''}${r.serial ? ` · serial ${r.serial}` : ''}`, { duration: 10000 });
      else toast.error(`${v.alias}: sin conexión · ${r.mensaje ?? 'Kushki no respondió'}`, { duration: 15000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo probar el datáfono'),
  });
  const editar = useMutation({
    mutationFn: (v: { id: string; data: { activo?: boolean; sedeId?: string | null } }) => datafonosApi.admin.editarTerminal(v.id, v.data),
    onSuccess: () => refrescar(),
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo actualizar'),
  });
  const guardarComision = useMutation({
    mutationFn: (pct: number) => datafonosApi.admin.guardarConfig(pct),
    onSuccess: ({ data }) => { toast.success(`Comisión de datáfono: ${data.comisionPct}%`); setComision(null); queryClient.invalidateQueries({ queryKey: ['admin-datafonos-config'] }); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo guardar la comisión'),
  });

  const guardarCredenciales = useMutation({
    mutationFn: () => datafonosApi.admin.guardarCredenciales(codigoModal!.titularId, { ...(firma.trim() && !esTienda ? { webhookSecret: firma.trim() } : {}), ...(llaveOne.trim() && !esTienda ? { kushkiOneCode: llaveOne.trim() } : {}), ...(codigo.trim() ? { businessCode: codigo.trim() } : {}), ...(esTienda && (codigo.trim() || canal !== canalOriginal) ? { canal } : {}) }),
    onSuccess: () => { toast.success('Credenciales guardadas'); setCodigoModal(null); setFirma(''); setCodigo(''); setLlaveOne(''); refrescar(); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudieron guardar'),
  });
  const sincronizar = useMutation({
    mutationFn: (e: { titularId: string; nombre: string; desde?: string }) => datafonosApi.admin.sincronizar(e.titularId, e.desde).then((r) => ({ e, r: r.data.resumen })),
    onSuccess: ({ e, r }) => {
      refrescar();
      if (r.omitida) { toast(`${e.nombre}: ${r.omitida}`, { duration: 8000 }); return; }
      toast.success(`${e.nombre}: ${r.revisadas} movimientos revisados · ${r.ventas} ventas nuevas · ${r.reembolsos} reembolsos${r.repetidas ? ` · ${r.repetidas} ya estaban registradas` : ''}${r.ignoradas ? ` · ${r.ignoradas} ignoradas (rechazadas u otros)` : ''}${r.sinAparato ? ` · ${r.sinAparato} sin identificar el datáfono` : ''}${r.errores ? ` · ${r.errores} con error` : ''}${r.campos ? ` · Kushki trae: ${(r.campos as string[]).join(', ')}` : ''}${r.revisadas === 0 && r.formaRespuesta ? ` · Respuesta de Kushki con: ${(r.formaRespuesta as string[]).join(', ') || '(vacía)'}` : ''}`, { duration: 20000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo sincronizar con Kushki', { duration: 10000 }),
  });
  // Le pregunta a cada datáfono (por su serial) qué ventas hizo y pasa a su datáfono las que estaban "sin identificar". No mueve dinero.
  const identificar = useMutation({
    mutationFn: (e: { titularId: string; nombre: string }) => datafonosApi.admin.identificarDatafonos(e.titularId, 30).then((r) => ({ e, r: r.data.resumen })),
    onSuccess: ({ e, r }) => {
      refrescar();
      if (r.pendientes === 0) { toast.success(`${e.nombre}: no hay ventas sin identificar en los últimos 30 días`, { duration: 8000 }); return; }
      const detalle = (r.porDatafono as { alias: string; transacciones: number; identificadas: number; error?: string }[])
        .map((d) => d.error ? `${d.alias}: no respondió (${d.error})` : `${d.alias}: ${d.identificadas} de ${d.transacciones} en Kushki`).join(' · ');
      const texto = `${e.nombre}: ${r.identificadas} de ${r.pendientes} ventas pasaron a su datáfono${r.sinCoincidencia ? ` · ${r.sinCoincidencia} sin coincidencia` : ''}${detalle ? ` · ${detalle}` : ''}`;
      if (r.identificadas > 0) toast.success(texto, { duration: 20000 }); else toast(texto, { duration: 20000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo consultar a Kushki', { duration: 10000 }),
  });
  // Importar un reporte de transacciones de la consola de Kushki (.csv): refleja lo que ya ocurrió (datáfono y/o página web)
  const [importarModal, setImportarModal] = useState(false);
  const [importCuenta, setImportCuenta] = useState('');
  const [importArchivo, setImportArchivo] = useState<File | null>(null);
  const importar = useMutation({
    mutationFn: () => datafonosApi.admin.importarVentas(importCuenta, importArchivo!).then((r) => r.data.resumen),
    onSuccess: (r) => {
      refrescar();
      setImportarModal(false); setImportArchivo(null);
      toast.success(`${r.ventas} ventas (${fmt(r.montoVentas)}: ${r.ventasWeb} de la web, ${r.ventasDatafono} de datáfonos) y ${r.reembolsos} reembolsos (${fmt(r.montoReembolsos)}) importados · ${r.repetidas} ya estaban · ${r.ignoradas} ignoradas (rechazadas o sin número)${r.errores ? ` · ${r.errores} con error` : ''}`, { duration: 20000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo importar el archivo', { duration: 10000 }),
  });

  // Comisión de datáfonos propia de una empresa (lo pactado con ella); vacía = usa la general
  const [comisionEmpresa, setComisionEmpresa] = useState<{ titularId: string; nombre: string } | null>(null);
  const [comisionEmpresaTexto, setComisionEmpresaTexto] = useState('');
  const guardarComisionEmpresa = useMutation({
    mutationFn: (v: { titularId: string; pct: number | null }) => datafonosApi.admin.guardarComisionEmpresa(v.titularId, v.pct),
    onSuccess: ({ data }) => {
      toast.success(data.comisionPropia === null ? `Ahora usa la comisión general (${data.efectiva}%)` : `Comisión de esa empresa: ${data.comisionPropia}%`);
      setComisionEmpresa(null);
      refrescar();
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo guardar la comisión'),
  });


  // Cambiar la comisión de las ventas ya hechas: primero una vista previa (solo lectura) y, si se confirma, se aplica a esas mismas ventas
  type Previa = {
    ventas: number; bruto: number; comisionActual: number; comisionNueva: number; diferencia: number; netoActual: number; netoNuevo: number;
    ventasQueSuben: number; ventasQueBajan: number; ventasIguales: number; tarifaNueva: { pct: number; fija: number }; tarifasActuales: { tarifa: string; ventas: number }[];
    porEmpresa: { titularId: string; nombre: string; ventas: number; diferencia: number }[];
  };
  const [previa, setPrevia] = useState<{ titularId: string } | null>(null); // titularId '' = todas las empresas
  const [previaDesde, setPreviaDesde] = useState('');
  const [previaHasta, setPreviaHasta] = useState(() => new Date().toISOString().slice(0, 10));
  const [previaPct, setPreviaPct] = useState('3.5');
  const [previaFija, setPreviaFija] = useState('450');
  const [calculada, setCalculada] = useState<string | null>(null); // los datos exactos con los que se calculó la vista previa
  const clavePrevia = `${previa?.titularId ?? ''}|${previaDesde}|${previaHasta}|${previaPct}|${previaFija}`;
  const parametrosPrevia = () => ({ desde: previaDesde, hasta: previaHasta, pct: Number(previaPct), fija: Number(previaFija), ...(previa?.titularId ? { titularId: previa.titularId } : {}) });
  const calcularPrevia = useMutation({
    mutationFn: () => datafonosApi.admin.recalcularComision(parametrosPrevia()).then((r) => r.data as Previa),
    onSuccess: () => setCalculada(clavePrevia),
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo calcular la vista previa'),
  });
  const aplicarPrevia = useMutation({
    mutationFn: () => datafonosApi.admin.aplicarComision(parametrosPrevia()).then((r) => r.data as { ventasActualizadas: number; diferenciaTotal: number; conError: number; empresas: { nombre: string; ventas: number; diferencia: number; error?: string }[] }),
    onSuccess: (r) => {
      setCalculada(null);
      toast.success(`Listo: ${r.ventasActualizadas} ventas ajustadas${r.conError ? ` · ${r.conError} empresa(s) con error, revisa abajo` : ''}`, { duration: 10000 });
      refrescar();
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo aplicar el cambio'),
  });
  const tarifaValida = previaPct.trim() !== '' && previaFija.trim() !== '' && Number(previaPct) >= 0 && Number(previaPct) <= 20 && Number(previaFija) >= 0;
  const abrirPrevia = (titularId: string) => { calcularPrevia.reset(); aplicarPrevia.reset(); setCalculada(null); setPrevia({ titularId }); };

  const quitarCodigo = useMutation({
    mutationFn: (titularId: string) => datafonosApi.admin.quitarBusinessCode(titularId),
    onSuccess: () => { toast.success('Credenciales quitadas'); refrescar(); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo quitar'),
  });

  const q = buscar.trim().toLowerCase();
  // Los "terminales" virtuales (datáfono sin identificar, página web) son del sistema, no aparatos: no se listan
  const todasLasTerminales = (terminalesQ.data?.terminales ?? []).filter((t) => !t.virtual);
  const todasLasEmpresas = terminalesQ.data?.empresas ?? [];
  // Con muchas empresas se busca por nombre de empresa, de tienda, alias o serial
  const terminales = q ? todasLasTerminales.filter((t) => `${t.alias} ${t.serial} ${t.titular} ${t.sede ?? ''}`.toLowerCase().includes(q)) : todasLasTerminales;
  const empresasCodigo = q ? todasLasEmpresas.filter((e) => e.nombre.toLowerCase().includes(q) || e.sedes.some((x) => x.nombre.toLowerCase().includes(q))) : todasLasEmpresas;
  const sinFirma = todasLasEmpresas.filter((e) => e.terminales > 0 && !e.firma);
  const esTienda = !!codigoModal?.titularId && (empresasQ.data ?? []).some((e) => (e.subcuentas ?? []).some((s) => s.id === codigoModal.titularId));
  const firmaOk = firma.trim() === '' || /^\S{8,300}$/.test(firma.trim());
  const codigoOk = codigo.trim() === '' || /^[A-Za-z0-9_-]{8,128}$/.test(codigo.trim());
  const llaveOneOk = llaveOne.trim() === '' || /^[A-Za-z0-9_-]{8,128}$/.test(llaveOne.trim());
  const hayAlgo = (firma.trim() !== '' && !esTienda) || (llaveOne.trim() !== '' && !esTienda) || codigo.trim() !== '' || (esTienda && canal !== canalOriginal);
  const urlWebhook = terminalesQ.data?.urlWebhook ?? '';
  const empresa = empresasQ.data?.find((e) => e.userId === form.titularId);
  const serialOk = /^[A-Za-z0-9_-]{4,64}$/.test(form.serial.trim());
  const puedeCrear = serialOk && form.alias.trim().length >= 2 && !!form.titularId && !crear.isPending;
  const pctEditado = comision ?? String(configQ.data ?? 0);

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      {terminalesQ.data && !terminalesQ.data.urlPublica && (
        <Panel style={{ padding: '14px 20px', borderColor: 'rgba(212,160,23,.45)' }}>
          <strong style={{ color: '#d4a017' }}>Falta la dirección pública del API.</strong>{' '}
          Agrega en Railway la variable <code>KUSHKI_ONE_WEBHOOK_URL</code> con la dirección del API; sin ella Kushki no sabe a dónde avisar.
        </Panel>
      )}
      {sinFirma.length > 0 && (
        <Panel style={{ padding: '14px 20px', borderColor: 'rgba(212,160,23,.45)' }}>
          <strong style={{ color: '#d4a017' }}>Falta la firma de webhooks de Kushki</strong> para: {sinFirma.slice(0, 6).map((e) => e.nombre).join(', ')}{sinFirma.length > 6 ? ` y ${sinFirma.length - 6} más` : ''}. Sin ella, las ventas que se hagan en sus datáfonos no se reflejan en TrendPay (Kushki las reintenta unas horas y luego las descarta).
        </Panel>
      )}

      <Panel>
        <PanelHeader
          title="Conexión con Kushki por empresa"
          icon={<KeyRound size={16} />}
          actions={<div style={{ display: 'flex', gap: 8 }}><Btn title="Recalcula la comisión de las ventas ya hechas de todas las empresas (primero muestra una vista previa)" onClick={() => abrirPrevia('')}>Comisión de ventas anteriores</Btn><Btn onClick={() => { setImportCuenta(''); setImportArchivo(null); setImportarModal(true); }}><FileUp size={14} /> Importar reporte de Kushki</Btn><Btn variant="primary" onClick={() => { setFirma(''); setCodigo(''); setLlaveOne(''); setCodigoModal({ titularId: '' }); }}><Plus size={14} /> Asignar firma de webhooks</Btn></div>}
        />
        <div style={{ padding: '12px 20px 4px', fontSize: 12, lineHeight: 1.7, opacity: 0.85 }}>
          <strong>Cómo se conectan los datáfonos.</strong> El cajero digita el valor en el aparato; TrendPay no le manda nada. Las ventas llegan de dos formas que pueden convivir: <strong>(1) sincronización</strong> — TrendPay le pregunta a Kushki cada 2 minutos con la llave privada de la empresa (columna Business-Code; basta con asignarla), y <strong>(2) webhook</strong> — Kushki avisa al instante, si te activan los webhooks de card present. Para el webhook, en la consola de la cuenta de <strong>card present</strong>:
          <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            <li>Entra a <strong>Desarrolladores → Webhooks</strong> y crea un webhook con esta dirección, marcando las transacciones aprobadas y las devoluciones:</li>
          </ol>
          {urlWebhook ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0', flexWrap: 'wrap' }}>
              <code style={{ background: 'rgba(var(--adm-card-rgb),.7)', padding: '6px 10px', borderRadius: 8, fontSize: 12, wordBreak: 'break-all' }}>{urlWebhook}</code>
              <Btn onClick={() => { navigator.clipboard.writeText(urlWebhook); toast.success('Dirección copiada'); }}><Copy size={13} /> Copiar</Btn>
            </div>
          ) : <div style={{ color: '#d4a017', margin: '6px 0' }}>Falta la dirección pública del API (arriba).</div>}
          <ol start={2} style={{ margin: 0, paddingLeft: 18 }}>
            <li>Copia la <strong>Webhook signature</strong> que sale arriba de esa misma página y pégala aquí para la empresa (se guarda cifrada y no se vuelve a mostrar).</li>
          </ol>
        </div>
        <div style={{ padding: '4px 20px 12px' }}>
          <Input label="" placeholder="Buscar empresa, tienda, datáfono o serial…" value={buscar} onChange={(e) => setBuscar(e.target.value)} style={{ maxWidth: 360 }} />
        </div>
        <Table headers={['Empresa', 'Datáfonos', 'Comisión datáfonos', 'Firma de webhooks (opcional)', 'Llave privada (Business-Code)', '']} empty="Aún no hay empresas con datáfonos">
          {empresasCodigo.flatMap((e) => [
            <Tr key={e.titularId}>
              <Td><strong>{e.nombre}</strong></Td>
              <Td>{e.terminales}</Td>
              <Td>
                {e.comisionPropia != null ? <Etiqueta texto={`${e.comisionPropia}% propia`} color="#c088f0" /> : <span style={{ fontSize: 12, opacity: 0.7 }}>General ({configQ.data ?? 0}%)</span>}
              </Td>
              <Td><Etiqueta texto={e.firma ? 'Configurada' : 'Falta'} color={e.firma ? '#6CC998' : '#d4a017'} /></Td>
              <Td>
                {e.configurado ? <Etiqueta texto="Guardada" color="#6CC998" /> : <Etiqueta texto="Falta" color="#d4a017" />}
                <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>Kushki One: {e.kushkiOne ? 'guardada' : 'falta'}</div>
              </Td>
              <Td>
                <div style={{ display: 'flex', gap: 6 }}>
                  {e.configurado && <Btn disabled={sincronizar.isPending} title="Vuelve a mirar las ventas de los últimos 7 días (las ya registradas no se duplican) y muestra qué campos trae Kushki" onClick={() => sincronizar.mutate({ titularId: e.titularId, nombre: e.nombre, desde: new Date(Date.now() - 7 * 86_400_000).toISOString() })}>Revisar últimos 7 días</Btn>}
                  {e.configurado && <Btn disabled={sincronizar.isPending} title="Trae ahora las ventas del datáfono desde Kushki (se hace solo cada 2 minutos)" onClick={() => sincronizar.mutate(e)}>{sincronizar.isPending && sincronizar.variables?.titularId === e.titularId ? 'Sincronizando…' : 'Sincronizar ahora'}</Btn>}
                  {e.configurado && <Btn disabled={identificar.isPending} title="Le pregunta a cada datáfono, por su serial, qué ventas hizo en los últimos 30 días y pasa las que están sin identificar a su datáfono y a su tienda (no mueve dinero)" onClick={() => identificar.mutate({ titularId: e.titularId, nombre: e.nombre })}>{identificar.isPending && identificar.variables?.titularId === e.titularId ? 'Identificando…' : 'Identificar datáfonos'}</Btn>}
                  <Btn title="Comisión de datáfonos de esta empresa" onClick={() => { setComisionEmpresaTexto(e.comisionPropia != null ? String(e.comisionPropia) : ''); setComisionEmpresa({ titularId: e.titularId, nombre: e.nombre }); }}>Comisión</Btn>
                  <Btn title="Simula qué pasaría con la comisión de las ventas ya hechas con la tarifa vigente (no cambia nada)" onClick={() => abrirPrevia(e.titularId)}>Comisión de ventas anteriores</Btn>
                  <Btn onClick={() => { setFirma(''); setCodigo(''); setLlaveOne(''); setCodigoModal({ titularId: e.titularId }); }}>{e.firma ? 'Cambiar' : 'Asignar'}</Btn>
                  {(e.firma || e.configurado) && <Btn variant="danger" disabled={quitarCodigo.isPending} onClick={() => { if (window.confirm(`¿Quitar las credenciales de ${e.nombre}? Sus datáfonos dejarán de reflejarse en TrendPay.`)) quitarCodigo.mutate(e.titularId); }}>Quitar</Btn>}
                </div>
              </Td>
            </Tr>,
            ...e.sedes.map((s) => (
              <Tr key={s.id}>
                <Td style={{ paddingLeft: 28 }}>↳ {s.nombre}<div style={{ fontSize: 11, opacity: 0.6 }}>{s.canal === 'web' ? 'Pagos de la página web (en línea)' : 'Llave propia de esta tienda (datáfonos)'}</div></Td>
                <Td>{s.terminales}</Td>
                <Td><span style={{ opacity: 0.5 }}>—</span></Td>
                <Td><span style={{ opacity: 0.5 }}>—</span></Td>
                <Td>{s.configurado ? <Etiqueta texto="Guardada" color="#6CC998" /> : <Etiqueta texto="Sin llave propia" color="#888" />}</Td>
                <Td>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {s.configurado && s.canal === 'web' && <Btn disabled={sincronizar.isPending} title="Vuelve a mirar los pagos en línea de los últimos 7 días (los ya registrados no se duplican). Sirve para comprobar que la conexión con Kushki trae datos" onClick={() => sincronizar.mutate({ titularId: s.id, nombre: `${e.nombre} · ${s.nombre}`, desde: new Date(Date.now() - 7 * 86_400_000).toISOString() })}>Revisar últimos 7 días</Btn>}
                    {s.configurado && <Btn disabled={sincronizar.isPending} title="Trae ahora las ventas de esta tienda desde Kushki (se hace solo cada 2 minutos)" onClick={() => sincronizar.mutate({ titularId: s.id, nombre: `${e.nombre} · ${s.nombre}` })}>{sincronizar.isPending && sincronizar.variables?.titularId === s.id ? 'Sincronizando…' : 'Sincronizar ahora'}</Btn>}
                    <Btn onClick={() => { setFirma(''); setCodigo(''); setLlaveOne(''); setCanal(s.canal ?? 'datafono'); setCanalOriginal(s.canal ?? 'datafono'); setCodigoModal({ titularId: s.id }); }}>{s.configurado ? 'Cambiar' : 'Asignar llave'}</Btn>
                    {s.configurado && <Btn variant="danger" disabled={quitarCodigo.isPending} onClick={() => { if (window.confirm(`¿Quitar la llave de ${s.nombre}? Sus ventas dejarán de reflejarse en esa tienda por esta vía.`)) quitarCodigo.mutate(s.id); }}>Quitar</Btn>}
                  </div>
                </Td>
              </Tr>
            )),
          ])}
        </Table>
      </Panel>

      <Panel>
        <PanelHeader title="Comisión de TrendPay por cobro con datáfono" icon={<Smartphone size={16} />} />
        <div style={{ padding: 20, display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ width: 160 }}>
            <Input label="Comisión (%)" type="number" min={0} max={20} step={0.1} value={pctEditado} onChange={(e) => setComision(e.target.value)} />
          </div>
          <div style={{ marginBottom: 14 }}>
            <Btn variant="primary" disabled={comision === null || guardarComision.isPending || Number.isNaN(Number(comision)) || comision.trim() === ''} onClick={() => guardarComision.mutate(Number(comision))}>Guardar</Btn>
          </div>
          <p style={{ margin: '0 0 16px', fontSize: 12, opacity: 0.7, maxWidth: 420 }}>
            Se descuenta del cobro antes de acreditar a la empresa, y a este porcentaje se le suma la parte fija en pesos de Admin → Comisiones. Aplica a los cobros nuevos; los ya hechos no cambian.
          </p>
        </div>
      </Panel>

      <Panel>
        <PanelHeader
          title={`Datáfonos (${terminales.length})`}
          icon={<Smartphone size={16} />}
          actions={<Btn variant="primary" onClick={() => setModal(true)}><Plus size={14} /> Registrar datáfono</Btn>}
        />
        <Table headers={['Nombre', 'Serial', 'Empresa', 'Sede', 'Cobros', 'Estado', '']} empty="Aún no hay datáfonos registrados">
          {terminales.map((t) => (
            <Tr key={t.id}>
              <Td><strong>{t.alias}</strong><div style={{ fontSize: 11, opacity: 0.6 }}>{t.modelo}</div></Td>
              <Td style={{ fontFamily: 'monospace', fontSize: 12 }}>{t.serial}</Td>
              <Td>{t.titular}</Td>
              <Td>
                {/* Cambiar la tienda a la que pertenece el datáfono */}
                <select
                  aria-label={`Tienda de ${t.alias}`}
                  value={t.sedeId ?? ''}
                  disabled={editar.isPending}
                  onChange={(e) => editar.mutate({ id: t.id, data: { sedeId: e.target.value || null } })}
                  style={{ background: 'rgba(var(--adm-card-rgb),.7)', border: '1.5px solid rgba(133,46,199,.25)', borderRadius: 8, padding: '6px 8px', fontSize: 12, color: 'var(--adm-text)', maxWidth: 200 }}
                >
                  <option value="">Toda la empresa</option>
                  {(empresasQ.data?.find((e) => e.userId === t.titularId)?.subcuentas ?? []).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </Td>
              <Td>{t.cobros}</Td>
              <Td><Etiqueta texto={t.activo ? 'Activo' : 'Desactivado'} color={t.activo ? '#6CC998' : '#888'} /></Td>
              <Td>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Btn disabled={probar.isPending} title="Comprueba que TrendPay alcanza este datáfono por Kushki One (no mueve dinero)" onClick={() => probar.mutate({ id: t.id, alias: t.alias })}>{probar.isPending && probar.variables?.id === t.id ? 'Probando…' : 'Probar'}</Btn>
                  <Btn variant={t.activo ? 'danger' : 'default'} disabled={editar.isPending} onClick={() => editar.mutate({ id: t.id, data: { activo: !t.activo } })}>
                    {t.activo ? 'Desactivar' : 'Activar'}
                  </Btn>
                </div>
              </Td>
            </Tr>
          ))}
        </Table>
      </Panel>

      <Panel>
        <PanelHeader title="Ventas por tienda y datáfono" icon={<Smartphone size={16} />} />
        <div style={{ padding: 20 }}><ResumenVentas admin /></div>
      </Panel>

      <Panel>
        <PanelHeader title="Últimos cobros" actions={<Btn onClick={refrescar}><RefreshCw size={14} /> Actualizar</Btn>} />
        <Table headers={['Fecha', 'Empresa', 'Datáfono', 'Movimiento', 'Monto', 'Estado', 'Detalle']} empty="Todavía no hay cobros con datáfono">
          {(cobrosQ.data ?? []).map((c) => (
            <Tr key={c.id}>
              <Td>{fmtDate(c.creado)}</Td>
              <Td>{c.empresa}</Td>
              <Td>{c.terminal}</Td>
              <Td><Etiqueta texto={c.tipo === 'reembolso' ? 'Reembolso' : 'Venta'} color={c.tipo === 'reembolso' ? '#C0392B' : '#852EC7'} /><div style={{ fontSize: 11, opacity: 0.6, marginTop: 2 }}>{c.cajero}</div></Td>
              <Td>{c.tipo === 'reembolso' ? '−' : ''}{fmt(c.monto)}{(c.comisionPct > 0 || (c.comisionFija ?? 0) > 0) && <div style={{ fontSize: 11, opacity: 0.6 }}>comisión {c.comisionPct}%{(c.comisionFija ?? 0) > 0 ? ` + $${c.comisionFija!.toLocaleString('es-CO')}` : ''}</div>}</Td>
              <Td><Etiqueta texto={c.estado.charAt(0).toUpperCase() + c.estado.slice(1)} color={COLOR_ESTADO[c.estado] ?? '#888'} /></Td>
              <Td style={{ fontSize: 12, opacity: 0.8 }}>{c.detalle ?? (c.ticketNumber ? `Ticket ${c.ticketNumber}` : c.estadoTerminal ?? '')}</Td>
            </Tr>
          ))}
        </Table>
      </Panel>

      <Modal open={!!codigoModal} onClose={() => { setCodigoModal(null); setFirma(''); setCodigo(''); setLlaveOne(''); }} title="Conexión con Kushki">
        <Select label="Empresa" value={codigoModal?.titularId ?? ''} onChange={(e) => setCodigoModal({ titularId: e.target.value })}>
          <option value="">Elige una empresa…</option>
          {(empresasQ.data ?? []).flatMap((e) => [
            <option key={e.userId} value={e.userId}>{e.nombre}</option>,
            ...(e.subcuentas ?? []).map((s) => <option key={s.id} value={s.id}>↳ {e.nombre} · {s.nombre} (llave propia de la tienda)</option>),
          ])}
        </Select>
        {!esTienda && (
          <>
            <Input label="Firma de webhooks (opcional: solo si Kushki te activa los webhooks)" type="password" autoComplete="off" value={firma} onChange={(e) => setFirma(e.target.value)} />
            {!firmaOk && <p style={{ color: '#C0392B', fontSize: 12, marginTop: -8 }}>Sin espacios, de 8 a 300 caracteres.</p>}
            <p style={{ fontSize: 12, opacity: 0.7, marginTop: -6 }}>Consola de Kushki, cuenta de card present → Desarrolladores → Webhooks: aparece arriba de la página. No se vuelve a mostrar.</p>
            <Input label="Llave Kushki One (opcional: para saber en qué datáfono se hizo cada venta)" type="password" autoComplete="off" value={llaveOne} onChange={(e) => setLlaveOne(e.target.value)} />
            {!llaveOneOk && <p style={{ color: '#C0392B', fontSize: 12, marginTop: -8 }}>Solo letras, números, guion y guion bajo (8 a 128 caracteres).</p>}
            <p style={{ fontSize: 12, opacity: 0.7, marginTop: -6 }}>Consola de Kushki, cuenta de card present → Desarrolladores → Branches: la llave privada de la credencial con la etiqueta “Kushki One”. Déjala vacía para conservar la guardada.</p>
          </>
        )}
        {esTienda && (
          <>
            <Select label="¿Qué cobra el Branch de esta llave?" value={canal} onChange={(e) => setCanal(e.target.value as 'datafono' | 'web')}>
              <option value="datafono">Datáfonos de la tienda (tarjeta presente)</option>
              <option value="web">Página web (pagos en línea: tarjeta, PSE, efectivo)</option>
            </Select>
            <p style={{ fontSize: 12, opacity: 0.7, marginTop: -6 }}>
              {canal === 'web'
                ? 'Cada pago aprobado en ese Branch de pagos en línea queda en esta cuenta con la comisión de datáfonos; los reembolsos se descuentan completos.'
                : 'Todo lo que Kushki registre en el Branch de esta tienda queda en esta tienda, sin importar el datáfono.'}
            </p>
          </>
        )}
        <Input label={esTienda ? 'Llave privada del Branch de esta tienda (Private Merchant ID) — déjala vacía para conservar la que ya está guardada' : 'Llave privada de la Branch de card present (Business-Code): para la sincronización cada 2 minutos'} type="password" autoComplete="off" value={codigo} onChange={(e) => setCodigo(e.target.value)} />
        {!codigoOk && <p style={{ color: '#C0392B', fontSize: 12, marginTop: -8 }}>Solo letras, números, guion y guion bajo (8 a 128 caracteres).</p>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn variant="ghost" onClick={() => { setCodigoModal(null); setFirma(''); setCodigo(''); setLlaveOne(''); }}>Cancelar</Btn>
          <Btn variant="primary" disabled={!codigoModal?.titularId || !hayAlgo || !firmaOk || !codigoOk || !llaveOneOk || guardarCredenciales.isPending} onClick={() => guardarCredenciales.mutate()}>{guardarCredenciales.isPending ? 'Guardando…' : 'Guardar'}</Btn>
        </div>
      </Modal>

      <Modal open={!!comisionEmpresa} onClose={() => setComisionEmpresa(null)} title={`Comisión de datáfonos · ${comisionEmpresa?.nombre ?? ''}`}>
        <p style={{ fontSize: 12, opacity: 0.75, marginTop: 0 }}>
          Es lo que TrendPay descuenta a esta empresa en cada venta de datáfono o de su página web. Si la dejas vacía usa la comisión general (<strong>{configQ.data ?? 0}%</strong>).
          Aplica a las ventas nuevas; las ya registradas no cambian.
        </p>
        <Input label="Comisión propia (%)" type="number" min={0} max={20} step={0.1} placeholder={`Vacío = general (${configQ.data ?? 0}%)`} value={comisionEmpresaTexto} onChange={(e) => setComisionEmpresaTexto(e.target.value)} />
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn variant="ghost" onClick={() => setComisionEmpresa(null)}>Cancelar</Btn>
          <Btn variant="primary" disabled={guardarComisionEmpresa.isPending || (comisionEmpresaTexto.trim() !== '' && (Number.isNaN(Number(comisionEmpresaTexto)) || Number(comisionEmpresaTexto) < 0 || Number(comisionEmpresaTexto) > 20))}
            onClick={() => guardarComisionEmpresa.mutate({ titularId: comisionEmpresa!.titularId, pct: comisionEmpresaTexto.trim() === '' ? null : Number(comisionEmpresaTexto) })}>
            {guardarComisionEmpresa.isPending ? 'Guardando…' : 'Guardar'}
          </Btn>
        </div>
      </Modal>

      <Modal open={!!previa} onClose={() => setPrevia(null)} title="Cambiar la comisión de ventas anteriores">
        <p style={{ fontSize: 12, opacity: 0.75, marginTop: 0 }}>
          Vuelve a calcular la comisión de las ventas de datáfono y de la página web ya hechas con otra tarifa. <strong>Primero se calcula una vista previa que no cambia nada.</strong> Si la confirmas,
          cada venta pasa a la tarifa nueva (una sola vez), la diferencia se suma o se resta a la billetera de la empresa con un movimiento de ajuste, y se avisa a la empresa.
          Si algún ajuste dejaría una billetera en negativo, a esa empresa no se le aplica. Las ventas reembolsadas desde TrendPay no se tocan.
        </p>
        <Select label="Empresa" value={previa?.titularId ?? ''} onChange={(e) => setPrevia({ titularId: e.target.value })}>
          <option value="">Todas las empresas</option>
          {(empresasQ.data ?? []).map((e) => <option key={e.userId} value={e.userId}>{e.nombre}</option>)}
        </Select>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Input label="Desde" type="date" value={previaDesde} onChange={(e) => setPreviaDesde(e.target.value)} />
          <Input label="Hasta" type="date" value={previaHasta} onChange={(e) => setPreviaHasta(e.target.value)} />
          <Input label="Tarifa nueva: %" type="number" min={0} max={20} step={0.1} value={previaPct} onChange={(e) => setPreviaPct(e.target.value)} />
          <Input label="Tarifa nueva: parte fija $" type="number" min={0} step={50} value={previaFija} onChange={(e) => setPreviaFija(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', margin: '8px 0 14px' }}>
          <Btn variant="ghost" onClick={() => setPrevia(null)}>Cerrar</Btn>
          <Btn variant="primary" disabled={!previaDesde || !previaHasta || !tarifaValida || calcularPrevia.isPending} onClick={() => calcularPrevia.mutate()}>{calcularPrevia.isPending ? 'Calculando…' : 'Calcular vista previa'}</Btn>
        </div>
        {calcularPrevia.data && calculada === clavePrevia && (() => {
          const r = calcularPrevia.data;
          return (
            <div style={{ fontSize: 13, display: 'grid', gap: 6 }}>
              <div><strong>{r.ventas}</strong> ventas por <strong>{fmt(r.bruto)}</strong> · tarifa nueva: {r.tarifaNueva.pct}% + {fmt(r.tarifaNueva.fija)}</div>
              <div>Comisión cobrada hasta hoy: <strong>{fmt(r.comisionActual)}</strong> ({r.tarifasActuales.map((t) => `${t.ventas} a ${t.tarifa}`).join(', ') || '—'})</div>
              <div>Comisión con la tarifa nueva: <strong>{fmt(r.comisionNueva)}</strong></div>
              <div style={{ color: r.diferencia >= 0 ? '#6CC998' : '#C0392B', fontWeight: 700 }}>
                {r.diferencia > 0 ? `Las empresas recibirían ${fmt(r.diferencia)} MÁS en total` : r.diferencia < 0 ? `Las empresas recibirían ${fmt(-r.diferencia)} MENOS en total` : 'Sin diferencia en total'}
              </div>
              <div style={{ opacity: 0.75 }}>{r.ventasQueBajan} ventas pagarían menos comisión · {r.ventasQueSuben} pagarían más · {r.ventasIguales} igual</div>
              {r.porEmpresa.length > 0 && (
                <div style={{ display: 'grid', gap: 2, opacity: 0.9 }}>
                  {r.porEmpresa.map((e) => <div key={e.titularId}>· {e.nombre}: {e.ventas} ventas · {e.diferencia >= 0 ? 'recibe' : 'paga'} {fmt(Math.abs(e.diferencia))} {e.diferencia >= 0 ? 'más' : 'más de comisión'}</div>)}
                </div>
              )}
              {r.ventas > 0 && (
                <div style={{ marginTop: 6 }}>
                  <Btn variant="danger" disabled={aplicarPrevia.isPending}
                    onClick={() => { if (window.confirm(`¿Aplicar ${r.tarifaNueva.pct}% + ${fmt(r.tarifaNueva.fija)} a ${r.ventas} ventas anteriores?\n\nEsto SÍ cambia saldos: ${r.diferencia >= 0 ? 'se acreditan' : 'se descuentan'} ${fmt(Math.abs(r.diferencia))} en total a las billeteras. Queda registrado y no se puede deshacer desde aquí.`)) aplicarPrevia.mutate(); }}>
                    {aplicarPrevia.isPending ? 'Aplicando…' : 'Aplicar a estas ventas'}
                  </Btn>
                </div>
              )}
            </div>
          );
        })()}
        {aplicarPrevia.data && (
          <div style={{ fontSize: 13, display: 'grid', gap: 4, marginTop: 10, padding: 10, borderRadius: 10, background: 'rgba(108,201,152,.12)' }}>
            <strong>Aplicado: {aplicarPrevia.data.ventasActualizadas} ventas ajustadas · diferencia total {fmt(aplicarPrevia.data.diferenciaTotal)}</strong>
            {aplicarPrevia.data.empresas.map((e) => <div key={e.nombre} style={{ color: e.error ? '#C0392B' : undefined }}>· {e.nombre}: {e.error ? `NO se aplicó (${e.error})` : `${e.ventas} ventas · ${e.diferencia >= 0 ? 'se acreditaron' : 'se descontaron'} ${fmt(Math.abs(e.diferencia))}`}</div>)}
          </div>
        )}
      </Modal>

      <Modal open={importarModal} onClose={() => setImportarModal(false)} title="Importar reporte de Kushki">
        <p style={{ fontSize: 12, opacity: 0.75, marginTop: 0 }}>
          Sube el archivo .csv de transacciones de la consola de Kushki. Las filas de datáfono y las de pagos en línea (tarjeta no presente, PSE, efectivo) se reconocen solas.
          Se acredita con la comisión de datáfonos de esa empresa (la propia, o la general de <strong>{configQ.data ?? 0}%</strong>) y cada movimiento conserva su fecha real. Lo que ya esté registrado no se duplica; los rechazados no se cuentan.
        </p>
        <Select label="¿A qué cuenta se acredita?" value={importCuenta} onChange={(e) => setImportCuenta(e.target.value)}>
          <option value="">Elige la cuenta…</option>
          {(empresasQ.data ?? []).flatMap((e) => [
            <option key={e.userId} value={e.userId}>{e.nombre} (cuenta principal)</option>,
            ...(e.subcuentas ?? []).map((s) => <option key={s.id} value={s.id}>↳ {e.nombre} · {s.nombre}</option>),
          ])}
        </Select>
        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, margin: '4px 0 6px' }}>Archivo .csv</label>
        <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => setImportArchivo(e.target.files?.[0] ?? null)} style={{ marginBottom: 14, fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn variant="ghost" onClick={() => setImportarModal(false)}>Cancelar</Btn>
          <Btn variant="primary" disabled={!importCuenta || !importArchivo || importar.isPending} onClick={() => importar.mutate()}>{importar.isPending ? 'Importando…' : 'Importar'}</Btn>
        </div>
      </Modal>

      <Modal open={modal} onClose={() => setModal(false)} title="Registrar datáfono">
        <Input label="Número de serie del terminal" placeholder="Ej. TJ54241P20911" value={form.serial} onChange={(e) => setForm({ ...form, serial: e.target.value })} />
        {form.serial.trim() !== '' && !serialOk && <p style={{ color: '#C0392B', fontSize: 12, marginTop: -8 }}>Solo letras, números, guion y guion bajo (4 a 64 caracteres).</p>}
        <p style={{ fontSize: 12, opacity: 0.7, marginTop: -6 }}>Es el serial del aparato (va impreso atrás, como “SN”), no el código de terminal ni el Merchant ID.</p>
        <Input label="Nombre (cómo lo verá el cajero)" placeholder="Ej. Caja 1" value={form.alias} onChange={(e) => setForm({ ...form, alias: e.target.value })} />
        <Select label="Empresa dueña de la billetera" value={form.titularId} onChange={(e) => setForm({ ...form, titularId: e.target.value, sedeId: '' })}>
          <option value="">Elige una empresa…</option>
          {(empresasQ.data ?? []).map((e) => <option key={e.userId} value={e.userId}>{e.nombre}</option>)}
        </Select>
        <Select label="Sede que lo usa (opcional)" value={form.sedeId} onChange={(e) => setForm({ ...form, sedeId: e.target.value })} disabled={!empresa}>
          <option value="">Toda la empresa</option>
          {(empresa?.subcuentas ?? []).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </Select>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn variant="ghost" onClick={() => setModal(false)}>Cancelar</Btn>
          <Btn variant="primary" disabled={!puedeCrear} onClick={() => crear.mutate()}>{crear.isPending ? 'Guardando…' : 'Registrar'}</Btn>
        </div>
      </Modal>
    </div>
  );
}
