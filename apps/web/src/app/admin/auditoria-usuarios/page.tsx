'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Panel, PanelHeader, Table, Tr, Td, Btn, Etiqueta, fmtDate, fmtFecha, type Tono } from '@/components/admin/ui';
import { RotateCcw, Download } from 'lucide-react';
import { downloadCsv } from '@/lib/exportCsv';

const ACTION_TONO: Record<string, Tono> = { CUENTA_BANCARIA_AGREGADA: 'bien', CAMBIO_PIN: 'espera', CUENTA_BANCARIA_ELIMINADA: 'mal' };
const CAMPO_LABELS: Record<string,string> = { nombre:'Nombre', correo:'Correo', celular:'Celular', ciudad:'Ciudad', pin:'PIN', banco:'Banco' };
const ACTION_LABELS: Record<string,string> = { CAMBIO_PERFIL:'Cambio de perfil', CAMBIO_PIN:'Cambio de PIN', CUENTA_BANCARIA_AGREGADA:'Cuenta añadida', CUENTA_BANCARIA_ELIMINADA:'Cuenta eliminada' };

export default function AuditoriaUsuariosPage() {
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['audit-users'],
    queryFn: () => api.get('/user-audit/admin?limit=100'),
    select: d => d.data,
    refetchInterval: 15000,
  });

  const logs: any[] = data?.logs || [];
  const needsMigration = data?._info;

  function exportarCsv() {
    downloadCsv('auditoria-usuarios', ['Acción', 'Campo', 'Valor anterior', 'Valor nuevo', 'Usuario', 'Cédula', 'Fecha'],
      logs.map((l: any) => {
        const isPIN = l.campo === 'pin';
        return [
          ACTION_LABELS[l.accion] || l.accion || '',
          CAMPO_LABELS[l.campo] || l.campo || '',
          isPIN ? '••••' : (l.valorAntes || l.valor_antes || ''),
          isPIN ? '••••' : (l.valorDespues || l.valor_despues || ''),
          l.usuario_nombre || '',
          l.usuario_cedula || '',
          fmtDate(l.createdAt || l.created_at),
        ];
      }));
  }

  let rows: React.ReactNode;
  if (isLoading) {
    rows = <Tr><Td className="adm-vacio" colSpan={7}>Cargando…</Td></Tr>;
  } else if (logs.length === 0) {
    rows = (
      <Tr><Td className="adm-vacio" colSpan={7}>
        Sin cambios registrados aún.<br />
        Edita el perfil de un usuario para ver los cambios aquí.
      </Td></Tr>
    );
  } else {
    rows = logs.map((l:any) => {
      const isPIN = l.campo === 'pin';
      return (
        <Tr key={l.id}>
          <Td><Etiqueta tono={ACTION_TONO[l.accion]}>{ACTION_LABELS[l.accion]||l.accion}</Etiqueta></Td>
          <Td>{CAMPO_LABELS[l.campo]||l.campo||'—'}</Td>
          <Td className="adm-gris">{isPIN?'••••':(l.valorAntes||l.valor_antes||'—')}</Td>
          <Td>{isPIN?'••••':(l.valorDespues||l.valor_despues||'—')}</Td>
          <Td>{l.usuario_nombre||'—'}</Td>
          <Td className="adm-mono">{l.usuario_cedula||'—'}</Td>
          <Td className="adm-gris adm-nowrap">{fmtFecha(l.createdAt||l.created_at)}</Td>
        </Tr>
      );
    });
  }

  return (
    <Panel>
      <PanelHeader title={`${logs.length} cambios registrados`} sub="Perfiles, PIN y cuentas bancarias. Las fotos de perfil no se registran. Se actualiza solo cada 15 segundos."
        actions={
          <>
            <Btn variant="ghost" onClick={() => refetch()}><RotateCcw size={16} /> Actualizar</Btn>
            <Btn variant="ghost" onClick={exportarCsv}><Download size={16} /> CSV</Btn>
          </>
        }
      />

      {needsMigration && (
        <p className="adm-texto adm-espera">La tabla de auditoría no existe aún. Ejecuta: <code>npm run migrate-v2</code></p>
      )}

      <Table headers={['Acción','Campo','Valor anterior','Valor nuevo','Usuario','Cédula','Fecha y hora']}>
        {rows}
      </Table>
    </Panel>
  );
}
