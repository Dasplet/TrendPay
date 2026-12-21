'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { demoApi } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';

// Aviso fijo en la cuenta demo: el dinero es ficticio. La cuenta principal puede devolverla a su historial de ejemplo.
export function AvisoDemo() {
  const user = useAuthStore((s) => s.user);
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const queryClient = useQueryClient();
  const reiniciar = useMutation({
    mutationFn: async () => (await demoApi.reiniciar()).data as { mensaje: string },
    onSuccess: async (d) => {
      await queryClient.invalidateQueries();
      await refreshUser().catch(() => {});
      toast.success(d.mensaje);
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo reiniciar la demo'),
  });
  if (!user?.esDemo) return null;
  const principal = !user.cuentaPadre;

  return (
    <div role="status" className="tp-aviso">
      <span>
        <strong>Cuenta demo.</strong> El dinero es ficticio: los cobros con QR y con datáfono se pagan solos en unos segundos y los retiros no llegan a ningún banco.
      </span>
      {principal && (
        <button
          type="button"
          disabled={reiniciar.isPending}
          onClick={() => { if (globalThis.confirm('¿Reiniciar la demo? Se borra lo que se hizo y vuelve el historial de ejemplo.')) reiniciar.mutate(); }}
          className="tp-boton-suave"
        >
          {reiniciar.isPending ? 'Reiniciando…' : 'Reiniciar demo'}
        </button>
      )}
    </div>
  );
}
