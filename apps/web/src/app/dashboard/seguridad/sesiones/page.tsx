'use client';

import toast from 'react-hot-toast';
import { useRouter } from 'next/navigation';
import { LogOut, Monitor, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authApi } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { EmptyState } from '@/components/user/UserTheme';
import { Panel, PanelCabecera } from '@/components/user/piezas';

function resumenDispositivo(userAgent?: string | null) {
  if (!userAgent) return 'Dispositivo desconocido';
  if (/Mobi|Android/i.test(userAgent)) return 'Dispositivo móvil';
  if (/Windows/i.test(userAgent)) return 'Windows';
  if (/Mac OS/i.test(userAgent)) return 'Mac';
  if (/Linux/i.test(userAgent)) return 'Linux';
  return 'Navegador de escritorio';
}

export default function SesionesPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const logout = useAuthStore((s) => s.logout);

  const { data: sesiones, isLoading } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => authApi.sessions(),
    select: (res) => res.data.sesiones as any[],
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => authApi.revokeSession(id),
    onSuccess: async (_data, id) => {
      const eraActual = sesiones?.find((s) => s.id === id)?.actual;
      if (eraActual) {
        toast.success('Cerraste esta sesión');
        await logout();
        router.push('/login');
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['auth-sessions-count'] });
      toast.success('Sesión cerrada');
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo cerrar la sesión'),
  });

  const revokeOthersMutation = useMutation({
    mutationFn: () => authApi.revokeOtherSessions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['auth-sessions-count'] });
      toast.success('Se cerraron las demás sesiones');
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo completar la acción'),
  });

  let content: React.ReactNode;
  if (isLoading) {
    content = <p className="tp-empty">Cargando sesiones…</p>;
  } else if (!sesiones?.length) {
    content = <EmptyState title="Sin sesiones activas" icon={<Monitor size={24} strokeWidth={1.5} />} />;
  } else {
    content = sesiones.map((s) => (
      <article key={s.id} className="tp-profile-option">
        <span className="tp-op-icon"><Monitor size={16} /></span>
        <div>
          <strong>{resumenDispositivo(s.userAgent)}{s.actual ? ' · Esta sesión' : ''}</strong>
          <small>{s.ip || 'IP desconocida'} · {new Date(s.createdAt).toLocaleString('es-CO')}</small>
        </div>
        <button className="tp-icon-button" aria-label="Cerrar sesión" disabled={revokeMutation.isPending} onClick={() => revokeMutation.mutate(s.id)}>
          <Trash2 size={16} />
        </button>
      </article>
    ));
  }

  return (
    <div className="tp-user-page">
      <Panel>
        <PanelCabecera
          title="Sesiones abiertas"
          actions={!isLoading && (sesiones?.length || 0) > 1 ? (
            <button type="button" className="tp-boton-suave tp-danger" disabled={revokeOthersMutation.isPending} onClick={() => revokeOthersMutation.mutate()}><LogOut size={16} /> Cerrar las demás</button>
          ) : undefined}
        />
        <section className="tp-profile-list tp-lista-dos">
          {content}
        </section>
      </Panel>
    </div>
  );
}
