'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Fingerprint, Smartphone, Trash2 } from 'lucide-react';
import { startRegistration } from '@simplewebauthn/browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { passkeyApi } from '@/lib/api';
import { dispositivoSoportaBiometria, fueCancelado, marcarBiometriaActivada } from '@/lib/biometria';
import { ThemeButton, UserModal } from '@/components/user/UserTheme';

interface Credencial { id: string; nombre: string | null; creadoAt: string; ultimoUsoAt: string | null }

const fecha = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Nunca');

// Nombre sugerido para reconocer el dispositivo en la lista
function nombreDelDispositivo() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Celular Android';
  if (/Windows/.test(ua)) return 'Computador con Windows';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'Este dispositivo';
}

export default function BiometriaPage() {
  const queryClient = useQueryClient();
  const [soporta, setSoporta] = useState<boolean | null>(null);
  useEffect(() => { void dispositivoSoportaBiometria().then(setSoporta); }, []);

  const listaQ = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => passkeyApi.listar(),
    select: (res) => res.data as { disponible: boolean; credenciales: Credencial[]; maximo: number },
  });
  const credenciales = listaQ.data?.credenciales ?? [];
  const lleno = credenciales.length >= (listaQ.data?.maximo ?? 5);

  const activar = useMutation({
    mutationFn: async () => {
      const { data: pedido } = await passkeyApi.registroOpciones();
      const respuesta = await startRegistration(pedido.options);
      return (await passkeyApi.registroVerificar({ respuesta, desafio: pedido.desafio, nombre: nombreDelDispositivo() })).data;
    },
    onSuccess: async (data) => {
      marcarBiometriaActivada(true);
      await queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      toast.success(data.mensaje || 'Huella o rostro activado');
    },
    onError: (err: any) => {
      if (fueCancelado(err)) return toast.error('Cancelaste la verificación. Intenta de nuevo.');
      if (err?.name === 'InvalidStateError') return toast.error('Este dispositivo ya está registrado');
      toast.error(err.response?.data?.mensaje || 'No se pudo activar la huella o el rostro en este dispositivo');
    },
  });

  const quitar = useMutation({
    mutationFn: (id: string) => passkeyApi.quitar(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      toast.success('Dispositivo quitado');
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo quitar el dispositivo'),
  });

  // Si ya no queda ninguno, este dispositivo deja de ofrecer el botón de ingreso
  useEffect(() => { if (listaQ.isSuccess && credenciales.length === 0) marcarBiometriaActivada(false); }, [listaQ.isSuccess, credenciales.length]);

  return (
    <UserModal title="Huella o rostro" subtitle="Entra a TrendPay sin escribir tu cédula ni tu PIN" size="md">
      <div className="tp-modal-content">
        {listaQ.data && !listaQ.data.disponible ? (
          <p style={{ fontSize: 13, opacity: 0.75 }}>Esta opción no está disponible para este tipo de cuenta.</p>
        ) : (
          <>
            <p style={{ fontSize: 13, opacity: 0.8 }}>
              Activa la huella o el rostro de este teléfono y en la pantalla de ingreso aparece el botón <strong>Entrar con huella o rostro</strong>.
              Tu huella y tu rostro nunca salen del teléfono. El PIN sigue funcionando como respaldo.
            </p>

            {soporta === false && (
              <p style={{ fontSize: 13, color: 'var(--tp-danger)' }}>
                Este dispositivo o navegador no permite entrar con huella o rostro. Abre TrendPay desde Chrome o Safari en un teléfono que tenga el desbloqueo con huella o rostro configurado.
              </p>
            )}

            <ThemeButton disabled={soporta !== true || lleno || activar.isPending} onClick={() => activar.mutate()}>
              <Fingerprint size={18} /> {activar.isPending ? 'Esperando tu huella o rostro...' : 'Activar en este dispositivo'}
            </ThemeButton>
            {lleno && <p style={{ fontSize: 13, opacity: 0.7 }}>Llegaste al máximo de {listaQ.data?.maximo} dispositivos. Quita uno para agregar otro.</p>}

            <hr className="tp-divider" />
            <p className="tp-modal-label">Dispositivos con huella o rostro</p>
            {listaQ.isLoading ? <p>Cargando...</p> : credenciales.length === 0 ? (
              <p style={{ fontSize: 13, opacity: 0.7 }}>Todavía no has activado ningún dispositivo.</p>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {credenciales.map((c) => (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12, background: 'rgba(var(--adm-card-rgb), .6)' }}>
                    <Smartphone size={20} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ display: 'block' }}>{c.nombre || 'Dispositivo'}</strong>
                      <small style={{ opacity: 0.65 }}>Activado {fecha(c.creadoAt)} · Último uso: {fecha(c.ultimoUsoAt)}</small>
                    </div>
                    <button type="button" aria-label={`Quitar ${c.nombre || 'dispositivo'}`} disabled={quitar.isPending}
                      onClick={() => { if (window.confirm(`¿Quitar ${c.nombre || 'este dispositivo'}? Ya no podrá entrar con huella o rostro.`)) quitar.mutate(c.id); }}
                      style={{ background: 'transparent', border: 0, color: 'inherit', cursor: 'pointer', opacity: 0.7 }}>
                      <Trash2 size={18} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </UserModal>
  );
}
