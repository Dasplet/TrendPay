'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Panel, PanelHeader, Btn, Etiqueta, type Tono } from '@/components/admin/ui';
import toast from 'react-hot-toast';
import { downloadCsv } from '@/lib/exportCsv';
import { ChevronDown, Download } from 'lucide-react';

const CAMPO_LABELS: Record<string,string> = { nombre:'Nombre', correo:'Correo', celular:'Celular', ciudad:'Ciudad', bloqueado:'Bloqueado', kycNivel:'Nivel KYC', pin:'PIN', habilitado:'Habilitado', status:'Estado' };

function fmtValor(campo: string, v: any) {
  if (v === null || v === undefined || v === '') return '—';
  if (campo === 'bloqueado' || campo === 'habilitado') return v === true || v === 'true' ? 'Sí' : 'No';
  return String(v);
}

// Nombre de cada acción y tono de su punto
const ACTION_STYLE: Record<string, { label: string; tono: Tono }> = {
  LOGIN:                  { label: 'Inicio de sesión', tono: 'bien' },
  RETIRO_APROBADO:        { label: 'Retiro aprobado', tono: 'bien' },
  RETIRO_RECHAZADO:       { label: 'Retiro rechazado', tono: 'mal' },
  COMISION_MODIFICADA:    { label: 'Comisión modificada', tono: 'espera' },
  USUARIO_VERIFICADO_KYC: { label: 'Usuario verificado KYC', tono: 'bien' },
  BLOQUEO_CUENTA:         { label: 'Bloqueo de cuenta', tono: 'mal' },
  CONFIG_ACTUALIZADA:     { label: 'Configuración actualizada', tono: 'espera' },
  BANCO_TOGGLE:           { label: 'Banco deshabilitado', tono: 'espera' },
  BANCO_CREAR:            { label: 'Banco creado', tono: 'bien' },
  CREAR_USUARIO:          { label: 'Usuario creado', tono: 'neutro' },
  EDITAR_USUARIO:         { label: 'Usuario editado', tono: 'neutro' },
  ELIMINAR_USUARIO:       { label: 'Usuario eliminado', tono: 'mal' },
  ELIMINAR_CUENTA:        { label: 'Cuenta eliminada', tono: 'mal' },
  PROGRAMAR_ELIMINACION:  { label: 'Eliminación programada', tono: 'espera' },
  CANCELAR_ELIMINACION:   { label: 'Eliminación cancelada', tono: 'bien' },
  LIMPIAR_DATOS:          { label: 'Limpieza de datos de prueba', tono: 'mal' },
  ELIMINAR_RETIROS_PRUEBA: { label: 'Retiros de prueba eliminados', tono: 'mal' },
  CREAR_TERMINAL_KUSHKI:  { label: 'Datáfono registrado', tono: 'neutro' },
  EDITAR_TERMINAL_KUSHKI: { label: 'Datáfono editado', tono: 'neutro' },
  GUARDAR_BUSINESS_CODE_KUSHKI_ONE: { label: 'Business-Code de Kushki One asignado', tono: 'neutro' },
  QUITAR_BUSINESS_CODE_KUSHKI_ONE:  { label: 'Business-Code de Kushki One quitado', tono: 'mal' },
  CAMBIAR_COMISION_DATAFONO: { label: 'Comisión de datáfono cambiada', tono: 'espera' },
};

function AuditLogDetail({ antes, despues, datos }: Readonly<{ antes: any; despues: any; datos: any }>) {
  if (antes || despues) {
    return (
      <div className="adm-cambios">
        {Object.keys({ ...antes, ...despues }).map(campo => (
          <div key={campo}>
            <span>{CAMPO_LABELS[campo] || campo}</span>
            <s>{fmtValor(campo, antes?.[campo])}</s>
            <span>→</span>
            <b>{fmtValor(campo, despues?.[campo])}</b>
          </div>
        ))}
      </div>
    );
  }
  if (datos && Object.keys(datos).length > 0) {
    return (
      <pre className="adm-pre">{JSON.stringify(datos, null, 2)}</pre>
    );
  }
  return null;
}

function timeAgo(d: string) {
  const diff = Date.now() - new Date(d).getTime();
  if (diff < 60000) return 'Hace unos segundos';
  if (diff < 3600000) return `Hace ${Math.floor(diff/60000)} min`;
  if (diff < 86400000) return `Hace ${Math.floor(diff/3600000)} h`;
  return new Date(d).toLocaleDateString('es-CO', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
}

export default function AuditoriaAdminPage() {
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['audit-admin'],
    queryFn: () => api.get('/admin/audit?limit=100').catch(()=>({ data:{ logs:[] }})),
    select: d => d.data,
  });
  const apiLogs: any[] = data?.logs||[];
  const logs = apiLogs;
  const isReal = true; // solo se muestran registros reales

  function exportarCsv() {
    if (!isReal) return toast.error('Aún no hay registros reales para exportar');
    downloadCsv('auditoria-admin', ['Acción', 'Detalle', 'Realizado por', 'Fecha'],
      logs.map((l: any) => [
        (ACTION_STYLE[l.accion || ''] || { label: l.accion || 'Acción' }).label,
        l.datos ? JSON.stringify(l.datos).slice(0, 200) : l.tabla || '',
        l.user?.nombre || '',
        timeAgo(l.createdAt || l.created_at),
      ]));
  }

  return (
    <Panel>
      <PanelHeader title="Acciones de administradores"
        actions={<Btn variant="ghost" onClick={exportarCsv}><Download size={16} /> Exportar</Btn>}
      />
      {logs.length === 0 && <div className="adm-vacio">Todavía no hay registros de auditoría</div>}
      {logs.map((l: any) => {
        const accion = ACTION_STYLE[l.accion || ''] || { label: l.accion || 'Acción', tono: 'neutro' as Tono };
        const desc   = l.datos?.motivo || l.datos?.banco || l.tabla || '';
        const isOpen = expanded === l.id;
        return (
          <div key={l.id}>
            <button type="button" className="adm-desplegar" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? null : l.id)}>
              <Etiqueta tono={accion.tono}>{''}</Etiqueta>
              <div>
                <strong>{accion.label}</strong>
                <span className="adm-sub">{l.user?.nombre || 'Sistema'}{desc ? ` · ${desc}` : ''}</span>
              </div>
              <span className="adm-suave">{timeAgo(l.createdAt || l.created_at)}</span>
              <ChevronDown size={16} />
            </button>

            {isOpen && (
              <div className="adm-desplegado">
                <div className="adm-meta">
                  <span>Realizado por <b>{l.user?.nombre || 'Sistema'}</b></span>
                  {l.user?.cedula && <span>Cédula <b className="adm-mono">{l.user.cedula}</b></span>}
                  {l.ip && <span>IP <b className="adm-mono">{l.ip}</b></span>}
                  {l.registroId && <span>Registro <b className="adm-mono">{l.registroId}</b></span>}
                </div>
                <AuditLogDetail antes={l.datos?.antes} despues={l.datos?.despues} datos={l.datos} />
              </div>
            )}
          </div>
        );
      })}
    </Panel>
  );
}
