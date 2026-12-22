'use client';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Etiqueta } from '@/components/admin/ui';
import { LimpiezaDatos } from '@/components/admin/LimpiezaDatos';

function EstadoFila({ ok, titulo, detalle }: { ok?: boolean; titulo: string; detalle: string }) {
  return (
    <div>
      <div><strong>{titulo}</strong><small>{detalle}</small></div>
      <Etiqueta tono={ok === undefined ? 'neutro' : ok ? 'bien' : 'espera'}>{ok === undefined ? '…' : ok ? 'Activo' : 'Pendiente'}</Etiqueta>
    </div>
  );
}

export default function ConfiguracionPage() {
  const { data: seg } = useQuery({ queryKey:['admin-seguridad'], queryFn:()=>adminApi.seguridadEstado(), select:d=>d.data });


  return (
    <div className="adm-pila">
      <Panel>
        <PanelHeader title="Seguridad de credenciales y archivos" />
        <div className="adm-filas">
          <EstadoFila ok={seg?.secretosAws?.activo} titulo="Credenciales en AWS Secrets Manager"
            detalle={seg?.secretosAws?.activo ? `${seg.secretosAws.cargados} credenciales cargadas desde AWS al arrancar` : 'Siguen en las variables de Railway'} />
          <EstadoFila ok={seg?.llaveKms} titulo="Llave de cifrado protegida por AWS KMS"
            detalle={seg?.llaveKms ? 'Los datos nuevos se cifran con una llave que solo KMS puede entregar' : 'Se usa la llave antigua guardada en Railway'} />
          <EstadoFila ok={seg?.almacenamiento?.cifradoBucket === 'kms' || (seg?.almacenamiento?.modo === 'bd' && seg?.llaveKms)} titulo="Documentos de clientes cifrados"
            detalle={seg ? (seg.almacenamiento.modo === 's3' ? `Bucket privado · cifrado: ${seg.almacenamiento.cifradoBucket === 'kms' ? 'con tu llave de KMS' : seg.almacenamiento.cifradoBucket}` : `En la base de datos (${seg.almacenamiento.archivosEnBaseDeDatos} archivos)`) : 'Consultando…'} />
          <EstadoFila ok={seg ? Object.values(seg.pendientesDeMigrar as Record<string, number>).every((n) => n === 0) : undefined} titulo="Datos antiguos re-cifrados"
            detalle={seg ? (Object.values(seg.pendientesDeMigrar as Record<string, number>).every((n) => n === 0) ? 'Nada pendiente' : 'Quedan cuentas, retiros o enlaces con la llave antigua') : 'Consultando…'} />
        </div>
        {(seg?.alertas || []).length > 0 && (
          <div className="tp-nota tp-nota-pie adm-espera">
            {(seg.alertas as string[]).map((a) => <div key={a}>{a}</div>)}
          </div>
        )}
      </Panel>

      <LimpiezaDatos />
    </div>
  );
}
