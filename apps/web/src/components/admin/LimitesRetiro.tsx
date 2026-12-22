'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Gauge, Pencil } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Table, Tr, Td, Btn, Modal, Input, fmt } from '@/components/admin/ui';

interface Empresa { id: string; nombre: string; cedula: string; limite: number | null; retiradoHoy: number }
interface Edicion { id?: string; nombre: string; valor: string; propio: boolean }

// Tope diario de retiros: uno general y, si hace falta, uno propio por empresa (la suma de la cuenta principal y sus tiendas)
export function LimitesRetiro() {
  const qc = useQueryClient();
  const [busqueda, setBusqueda] = useState('');
  const [editando, setEditando] = useState<Edicion | null>(null);
  const { data, isLoading, isError } = useQuery({ queryKey: ['admin-limites-retiro'], queryFn: () => adminApi.limitesRetiro(), select: (d) => d.data });

  const guardar = useMutation({
    mutationFn: ({ limite, id }: { limite: number | null; id?: string }) => adminApi.guardarLimiteRetiro(limite, id),
    onSuccess: (_r, { limite }) => {
      toast.success(limite === null ? 'La empresa vuelve a usar el límite general' : `Límite diario guardado: ${fmt(limite)}`);
      setEditando(null);
      qc.invalidateQueries({ queryKey: ['admin-limites-retiro'] });
    },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo guardar el límite'),
  });

  const general: number = data?.general ?? 0;
  const q = busqueda.trim().toLowerCase();
  const empresas = ((data?.empresas ?? []) as Empresa[]).filter((e) => !q || e.nombre.toLowerCase().includes(q) || e.cedula.toLowerCase().includes(q));
  const valor = Number(editando?.valor || 0);
  const valido = !!data && valor >= data.minimo && valor <= data.maximo;

  let aviso = '';
  if (isLoading) aviso = 'Cargando...';
  else if (isError) aviso = 'No se pudieron cargar los límites';
  else if (empresas.length === 0) aviso = 'Sin empresas';

  return (
    <Panel>
      <PanelHeader title="Límite diario de retiro" icon={<Gauge size={16} />}
        actions={data && (
          <Btn variant="ghost" onClick={() => setEditando({ nombre: 'Límite general', valor: String(general), propio: false })}>
            <Pencil size={13} /> General: {fmt(general)}
          </Btn>
        )}
      />
      <div style={{ padding: '14px 20px 0' }}>
        <div style={{ fontSize: 12, color: 'var(--adm-muted)', marginBottom: 12, lineHeight: 1.6 }}>
          Lo máximo que una empresa puede retirar en un día, sumando la cuenta principal y sus tiendas. El día empieza a medianoche, hora de Colombia.
          Las empresas sin límite propio usan el general.
        </div>
        <Input aria-label="Buscar empresa" placeholder="Buscar empresa por nombre o documento" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
      </div>
      <Table headers={['Empresa', 'Límite diario', 'Retirado hoy', 'Le queda hoy', '']}>
        {aviso ? (
          <Tr><Td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'var(--adm-muted)' }}>{aviso}</Td></Tr>
        ) : empresas.map((e) => {
          const limite = e.limite ?? general;
          return (
            <Tr key={e.id}>
              <Td><div><div style={{ fontWeight: 600 }}>{e.nombre}</div><div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>{e.cedula}</div></div></Td>
              <Td><div><strong>{fmt(limite)}</strong><div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>{e.limite === null ? 'General' : 'Propio'}</div></div></Td>
              <Td>{fmt(e.retiradoHoy)}</Td>
              <Td>{fmt(Math.max(0, limite - e.retiradoHoy))}</Td>
              <Td><Btn variant="ghost" onClick={() => setEditando({ id: e.id, nombre: e.nombre, valor: String(limite), propio: e.limite !== null })}><Pencil size={13} /> Cambiar</Btn></Td>
            </Tr>
          );
        })}
      </Table>

      <Modal open={!!editando} onClose={() => setEditando(null)} title={editando?.id ? 'Límite diario de la empresa' : 'Límite diario general'}>
        {editando && (
          <div>
            <div style={{ fontSize: 13, color: 'var(--adm-muted)', marginBottom: 14 }}>
              {editando.id ? editando.nombre : 'Aplica a todas las empresas que no tienen un límite propio.'}
            </div>
            <Input label="Límite por día (pesos)" inputMode="numeric" autoComplete="off" value={editando.valor ? Number(editando.valor).toLocaleString('es-CO') : ''}
              onChange={(e) => setEditando({ ...editando, valor: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
            {!valido && data && <div style={{ fontSize: 12, color: '#C0392B', marginBottom: 12 }}>Debe estar entre {fmt(data.minimo)} y {fmt(data.maximo)}.</div>}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {editando.id && editando.propio && (
                <Btn variant="ghost" disabled={guardar.isPending} onClick={() => guardar.mutate({ limite: null, id: editando.id })}>Usar el general</Btn>
              )}
              <Btn variant="primary" style={{ flex: 1, justifyContent: 'center' }} disabled={!valido || guardar.isPending} onClick={() => guardar.mutate({ limite: valor, id: editando.id })}>
                {guardar.isPending ? 'Guardando…' : 'Guardar límite'}
              </Btn>
            </div>
          </div>
        )}
      </Modal>
    </Panel>
  );
}
