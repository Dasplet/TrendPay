'use client';
import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Bell, CheckCheck, X, Trash2 } from 'lucide-react';

function timeAgo(d: string) {
  const diff = Date.now() - new Date(d).getTime();
  if (diff < 60000) return 'Hace unos segundos';
  if (diff < 3600000) return `Hace ${Math.floor(diff/60000)} min`;
  if (diff < 86400000) return `Hace ${Math.floor(diff/3600000)} h`;
  return new Date(d).toLocaleDateString('es-CO', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
}

// Tono del punto de cada aviso
const TIPO: Record<string, string> = { ok: 'bien', warning: 'espera', info: 'neutro', error: 'mal' };

const DISMISSED_KEY = 'trendpay-admin-notifs-dismissed';

function loadDismissed(): string[] {
  if (typeof window === 'undefined') return [];
  try { return JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]'); } catch { return []; }
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const qc = useQueryClient();

  useEffect(() => { setDismissed(loadDismissed()); }, []);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function persistDismissed(ids: string[]) {
    setDismissed(ids);
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids));
  }

  const { data } = useQuery({
    queryKey: ['admin-notifs'],
    queryFn:  () => api.get('/admin/notifications'),
    select:   d => d.data,
    refetchInterval: 30000,
  });

  const markRead = useMutation({
    mutationFn: () => api.put('/admin/notifications/read'),
    onSuccess:  () => qc.invalidateQueries({ queryKey:['admin-notifs'] }),
  });

  const allNotifs: any[] = data?.notificaciones || [];
  const notifs = allNotifs.filter(n => !dismissed.includes(n.id));
  const unread: number = notifs.filter(n => !n.leida).length;

  function dismissOne(id: string) {
    persistDismissed([...dismissed, id]);
  }

  function clearAll() {
    persistDismissed([...dismissed, ...allNotifs.map(n => n.id)]);
  }

  return (
    <div className="adm-notif">
      <button onClick={() => setOpen(!open)} className="tp-icon-button" aria-label={unread > 0 ? `Notificaciones, ${unread} sin leer` : 'Notificaciones'} aria-expanded={open}>
        <Bell size={16} />
        {unread > 0 && <i className="adm-notif-punto" />}
      </button>

      {open && (
        <>
          <div aria-hidden="true" className="adm-notif-fondo" onClick={() => setOpen(false)} />
          <div className="adm-notif-panel">
            <header>
              <strong>Notificaciones{unread > 0 && <span>{unread} sin leer</span>}</strong>
              <button onClick={() => setOpen(false)} aria-label="Cerrar"><X size={16} strokeWidth={1.5} /></button>
            </header>
            <ul>
              {notifs.length === 0 && <li className="adm-vacio">Sin notificaciones</li>}
              {notifs.map(n => (
                <li key={n.id}>
                  <i className={`tp-estado tp-estado-${TIPO[n.tipo] ?? 'neutro'}`} />
                  <div>
                    <strong className={n.leida ? 'leida' : undefined}>{n.titulo}</strong>
                    {n.mensaje && <p>{n.mensaje}</p>}
                    <small>{timeAgo(n.createdAt)}</small>
                  </div>
                  <button onClick={() => dismissOne(n.id)} title="Eliminar" aria-label="Eliminar"><X size={14} strokeWidth={1.5} /></button>
                </li>
              ))}
            </ul>
            {notifs.length > 0 && (
              <footer>
                {unread > 0 && <button onClick={() => markRead.mutate()} className="adm-btn adm-btn-ghost"><CheckCheck size={14} /> Leer todas</button>}
                <button onClick={clearAll} className="adm-btn adm-btn-ghost"><Trash2 size={14} /> Limpiar</button>
              </footer>
            )}
          </div>
        </>
      )}
    </div>
  );
}
