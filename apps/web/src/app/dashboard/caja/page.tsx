'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CreditCard } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { datafonosApi } from '@/lib/api';
import { ThemeButton, UserModal } from '@/components/user/UserTheme';

// ══ MODO CAJA ══
// Esta pantalla se abre en el propio datáfono. Una sola vez se elige qué caja es ESTE aparato (queda guardado en su navegador, no en la
// cuenta: varios datáfonos pueden usar la misma cuenta de la tienda). Después de cada cobro en Kushki ONE, el cajero anota aquí el
// monto y TrendPay pasa esa venta a esta caja.
const CLAVE = 'trendpay.cajaDelAparato';
type Caja = { terminalId: string; alias: string };
type Terminal = { id: string; alias: string; virtual?: boolean };
type Marca = { id: string; monto: number; identificada: boolean; creada: string };

const leerCaja = (): Caja | null => {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE) || 'null');
    return v && typeof v.terminalId === 'string' && typeof v.alias === 'string' ? v : null;
  } catch { return null; }
};

const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`;
const hora = (iso: string) => new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
const nota = { fontSize: 13, opacity: 0.75 } as const;

export default function CajaPage() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const esPrincipal = !!user && !user.cuentaPadre;
  const [caja, setCaja] = useState<Caja | null>(null);
  const [cargada, setCargada] = useState(false);
  const [eligiendo, setEligiendo] = useState<Terminal | null>(null);
  const [monto, setMonto] = useState('');

  useEffect(() => { setCaja(leerCaja()); setCargada(true); }, []);

  const guardarCaja = (c: Caja | null) => {
    if (c) localStorage.setItem(CLAVE, JSON.stringify(c)); else localStorage.removeItem(CLAVE);
    setCaja(c);
  };

  const terminalesQ = useQuery({
    queryKey: ['datafonos-terminales-caja', user?.id],
    queryFn: async () => (await datafonosApi.terminales()).data.terminales as Terminal[],
    enabled: cargada && !caja,
  });
  const opciones = (terminalesQ.data ?? []).filter((t) => !t.virtual);

  const marcasQ = useQuery({
    queryKey: ['caja-ventas', caja?.terminalId],
    queryFn: async () => (await datafonosApi.ventasCaja(caja!.terminalId)).data as { caja: string; marcas: Marca[] },
    enabled: !!caja,
    refetchInterval: 30_000, // las ventas de Kushki llegan cada 2 minutos; así el cajero ve cuando quedan en su caja
    retry: false,
  });

  // Si esa caja ya no existe o no es de esta cuenta, se vuelve a elegir
  const errorCaja = (marcasQ.error as any)?.response?.status;
  useEffect(() => {
    if (errorCaja === 404) { localStorage.removeItem(CLAVE); setCaja(null); toast.error('Esta caja ya no está disponible para tu cuenta. Elige de nuevo qué caja es este aparato.'); }
  }, [errorCaja]);

  const anotar = useMutation({
    mutationFn: async () => (await datafonosApi.anotarVenta(caja!.terminalId, Number(monto))).data as { marca: Marca },
    onSuccess: (data) => {
      setMonto('');
      toast.success(data.marca.identificada
        ? `Venta de ${pesos(data.marca.monto)} registrada en ${caja!.alias}`
        : `Venta de ${pesos(data.marca.monto)} anotada. Se pasa a ${caja!.alias} en cuanto Kushki la reporte (unos minutos)`);
      queryClient.invalidateQueries({ queryKey: ['caja-ventas'] });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo anotar la venta'),
  });

  const borrar = useMutation({
    mutationFn: async (id: string) => datafonosApi.borrarAnotacion(id),
    onSuccess: () => { toast.success('Anotación borrada'); queryClient.invalidateQueries({ queryKey: ['caja-ventas'] }); },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo borrar'),
  });

  const montoValido = Number(monto) >= 1000 && Number(monto) <= 100_000_000;

  return (
    <UserModal title="Modo caja" subtitle="Anota cada venta del datáfono para saber en qué caja se hizo" size="lg">
      <div className="tp-modal-content">
        {!cargada ? <p>Cargando...</p> : !caja ? (
          <>
            <p className="tp-modal-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><CreditCard size={15} />¿Qué caja es este aparato?</p>
            <p style={nota}>
              Hazlo una sola vez en cada datáfono. Queda guardado en este aparato (si se borran los datos del navegador, hay que elegirlo de nuevo).
            </p>
            {terminalesQ.isLoading ? <p>Cargando...</p> : opciones.length === 0 ? (
              <p style={nota}>Tu cuenta no tiene datáfonos registrados. Pídele a TrendPay que los registre.</p>
            ) : eligiendo ? (
              <>
                <p>¿Confirmas que <strong>este aparato</strong> es <strong>{eligiendo.alias}</strong>? Todas las ventas que se anoten aquí quedarán en {eligiendo.alias}.</p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <ThemeButton onClick={() => { guardarCaja({ terminalId: eligiendo.id, alias: eligiendo.alias }); setEligiendo(null); }}>Sí, es {eligiendo.alias}</ThemeButton>
                  <ThemeButton tone="secondary" onClick={() => setEligiendo(null)}>No</ThemeButton>
                </div>
              </>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {opciones.map((t) => <ThemeButton key={t.id} tone="secondary" onClick={() => setEligiendo(t)}>{t.alias}</ThemeButton>)}
              </div>
            )}
          </>
        ) : (
          <>
            <p style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>{caja.alias}</p>
            <p style={nota}>Después de cada cobro aprobado en Kushki ONE, escribe aquí el mismo valor y pulsa «Registrar venta».</p>
            <label className="tp-form-field">
              <span>Valor de la venta</span>
              <input
                value={monto}
                onChange={(e) => setMonto(e.target.value.replaceAll(/\D/g, ''))}
                onKeyDown={(e) => { if (e.key === 'Enter' && montoValido && !anotar.isPending) anotar.mutate(); }}
                placeholder="Ej. 35400" inputMode="numeric" autoFocus
              />
            </label>
            {monto && <p style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{pesos(Number(monto))}</p>}
            <ThemeButton disabled={!montoValido || anotar.isPending} onClick={() => anotar.mutate()}>
              {anotar.isPending ? 'Registrando…' : 'Registrar venta'}
            </ThemeButton>

            <p className="tp-modal-label" style={{ marginTop: 16 }}>Anotadas hoy en esta caja</p>
            {marcasQ.isLoading ? <p>Cargando...</p> : (marcasQ.data?.marcas ?? []).length === 0 ? (
              <p style={nota}>Todavía no hay ventas anotadas.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                {marcasQ.data!.marcas.map((m) => (
                  <li key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 14 }}>
                    <span>{hora(m.creada)} · <strong>{pesos(m.monto)}</strong></span>
                    {m.identificada ? (
                      <span style={{ color: 'var(--tp-success, #16a34a)' }}>✓ En {caja.alias}</span>
                    ) : (
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ opacity: 0.7 }}>Esperando a Kushki</span>
                        <button type="button" onClick={() => borrar.mutate(m.id)} disabled={borrar.isPending} style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', fontSize: 13 }}>Borrar</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p style={{ ...nota, marginTop: 16 }}>
              Si una venta sigue «Esperando a Kushki» después de 15 minutos, revisa que el valor sea exactamente el del cobro.
            </p>

            {esPrincipal ? (
              <ThemeButton tone="secondary" onClick={() => { if (window.confirm(`¿Cambiar la caja de este aparato? Ahora es ${caja.alias}.`)) guardarCaja(null); }}>
                Cambiar qué caja es este aparato
              </ThemeButton>
            ) : (
              <p style={nota}>Para cambiar qué caja es este aparato, entra en él con la cuenta principal de la empresa.</p>
            )}
          </>
        )}
      </div>
    </UserModal>
  );
}
