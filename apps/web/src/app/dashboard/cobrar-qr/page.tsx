'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { KeyRound, Plus, QrCode, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { kushkiApi, llavesBrebApi } from '@/lib/api';
import { ThemeButton, UserModal } from '@/components/user/UserTheme';
import { netoDeCobro, textoPct } from '@/lib/comision';

interface LlaveBreb { id: string; tipo: TipoLlave; valor: string; alias: string | null; estado: string }
type TipoLlave = 'celular' | 'correo' | 'documento' | 'alfanumerica';

const TIPOS_LLAVE: { clave: TipoLlave; label: string; ejemplo: string }[] = [
  { clave: 'celular', label: 'Celular', ejemplo: '3001234567' },
  { clave: 'correo', label: 'Correo', ejemplo: 'cobros@minegocio.co' },
  { clave: 'documento', label: 'Cédula o NIT', ejemplo: '1023456789' },
  { clave: 'alfanumerica', label: 'Alfanumérica', ejemplo: '@minegocio' },
];
const etiquetaTipo = (t: string) => TIPOS_LLAVE.find((x) => x.clave === t)?.label ?? t;

const tituloConIcono = { display: 'flex', alignItems: 'center', gap: 8 } as const;

export default function CobrarQrPage() {
  const queryClient = useQueryClient();
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const [nuevaTipo, setNuevaTipo] = useState<TipoLlave>('celular');
  const [nuevaValor, setNuevaValor] = useState('');
  const [nuevaAlias, setNuevaAlias] = useState('');

  const llavesQ = useQuery({
    queryKey: ['llaves-breb'],
    queryFn: () => llavesBrebApi.listar(),
    select: (r) => r.data as { llaves: LlaveBreb[]; maximo: number; puedeEditar: boolean },
  });
  const llaves = llavesQ.data?.llaves ?? [];
  const puedeEditar = !!llavesQ.data?.puedeEditar;
  const llenas = llaves.length >= (llavesQ.data?.maximo ?? 5);
  const ejemplo = TIPOS_LLAVE.find((t) => t.clave === nuevaTipo)?.ejemplo;

  const guardarLlave = useMutation({
    mutationFn: () => llavesBrebApi.crear({ tipo: nuevaTipo, valor: nuevaValor, alias: nuevaAlias || undefined }),
    onSuccess: async () => {
      setNuevaValor('');
      setNuevaAlias('');
      await queryClient.invalidateQueries({ queryKey: ['llaves-breb'] });
      toast.success('Llave guardada');
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo guardar la llave'),
  });

  const quitarLlave = useMutation({
    mutationFn: (id: string) => llavesBrebApi.quitar(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['llaves-breb'] });
      toast.success('Llave quitada');
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo quitar la llave'),
  });

  // ── QR Bre-B (cualquier banco): lo genera Kushki con el Branch de la empresa ──
  // Solo se ofrece si Kushki confirma que Bre-B está activo en ese Branch.
  const metodosQ = useQuery({
    queryKey: ['kushki-metodos'],
    queryFn: async () => (await kushkiApi.metodos()).data as { breb: boolean; pruebas?: boolean; comisionBreb?: { pct: number; fija: number } },
    staleTime: 60_000,
  });
  const brebActivo = !!metodosQ.data?.breb;
  const [brebMonto, setBrebMonto] = useState('');
  const tarifaBreb = metodosQ.data?.comisionBreb;
  const vistaPrevia = tarifaBreb && Number(brebMonto) >= 1000 ? netoDeCobro(Number(brebMonto), tarifaBreb.pct, tarifaBreb.fija) : null;
  const [breb, setBreb] = useState<{ qr: string; token: string; monto: number; venceEn: number; comision: number; neto: number } | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const segundosRestantes = breb ? Math.max(0, Math.ceil((breb.venceEn - ahora) / 1000)) : 0;
  const brebVencido = !!breb && segundosRestantes === 0;

  // Mientras el QR esté vigente se pregunta cada 4 s si el banco ya aprobó el pago; el servidor lo acredita igual
  // (conciliación cada 2 min) aunque esta pantalla se cierre.
  useEffect(() => {
    if (!breb || brebVencido) return;
    const reloj = setInterval(() => setAhora(Date.now()), 1000);
    const consulta = setInterval(async () => {
      try {
        const { data } = await kushkiApi.confirmarPSE(breb.token);
        if (data.estado === 'completado') {
          clearInterval(consulta);
          await refreshUser();
          queryClient.invalidateQueries();
          toast.success(`¡Pago recibido! ${Number(data.acreditado ?? breb.neto).toLocaleString('es-CO')} COP acreditados a tu billetera`);
          setBreb(null);
          setBrebMonto('');
        } else if (data.estado === 'rechazado') {
          clearInterval(consulta);
          toast.error('El pago no fue autorizado. Genera un nuevo QR para intentarlo de nuevo');
          setBreb(null);
        }
      } catch { /* se reintenta en el siguiente ciclo */ }
    }, 4000);
    return () => { clearInterval(reloj); clearInterval(consulta); };
  }, [breb, brebVencido, refreshUser, queryClient]);

  // Al vencer el contador se anula el QR también en Kushki (si no, el banco podría seguir dejándolo pagar). Si alguien alcanzó a pagarlo,
  // el servidor lo acredita igual.
  const tokenVencido = brebVencido ? breb?.token : undefined;
  useEffect(() => {
    if (!tokenVencido) return;
    kushkiApi.cancelarBreB(tokenVencido)
      .then(async ({ data }) => {
        if (data.estado === 'completado') {
          await refreshUser();
          queryClient.invalidateQueries();
          toast.success('El pago llegó justo al vencer el QR; tu saldo fue actualizado');
        } else if (breb) {
          setVerificando({ token: breb.token, monto: breb.monto, hasta: Date.now() + 90_000 });
        }
      })
      .catch(() => { /* el servidor sigue vigilando el QR unas horas */ });
  }, [tokenVencido, refreshUser, queryClient]);

  // Después de cancelar o de que venza el QR, se sigue verificando 90 s si el banco alcanzó a cobrarlo (el servidor lo vigila 2 h más)
  const [verificando, setVerificando] = useState<{ token: string; monto: number; hasta: number } | null>(null);
  useEffect(() => {
    if (!verificando) return;
    const consulta = setInterval(async () => {
      if (Date.now() > verificando.hasta) { setVerificando(null); return; }
      try {
        const { data } = await kushkiApi.confirmarPSE(verificando.token);
        if (data.estado === 'completado') {
          setVerificando(null);
          await refreshUser();
          queryClient.invalidateQueries();
          toast.success(`Llegó un pago de ${verificando.monto.toLocaleString('es-CO')} COP de ese QR y ya quedó acreditado`, { duration: 10000 });
        }
      } catch { /* se reintenta */ }
    }, 4000);
    return () => clearInterval(consulta);
  }, [verificando, refreshUser, queryClient]);

  const brebMutation = useMutation({
    mutationFn: async () => (await kushkiApi.iniciarBreB(Number(brebMonto))).data as { qr: string; token: string; expiraEnSegundos: number; comision: number; neto: number },
    onSuccess: (data) => {
      setAhora(Date.now());
      setBreb({ qr: data.qr, token: data.token, monto: Number(brebMonto), venceEn: Date.now() + data.expiraEnSegundos * 1000, comision: data.comision, neto: data.neto });
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || err.message || 'No se pudo generar el código QR'),
  });

  const cancelarBreb = useMutation({
    mutationFn: async () => (await kushkiApi.cancelarBreB(breb!.token)).data as { estado: string },
    onSuccess: async (data) => {
      if (data.estado === 'completado') {
        // El banco alcanzó a aprobarlo antes de cancelar: ya se acreditó
        await refreshUser();
        queryClient.invalidateQueries();
        toast.success('El pago ya había sido aprobado; tu saldo fue actualizado');
      } else {
        toast.success('Código QR cancelado');
        if (breb) setVerificando({ token: breb.token, monto: breb.monto, hasta: Date.now() + 90_000 });
      }
      setBreb(null);
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo cancelar el código QR'),
  });

  return (
    <UserModal title="Cobrar con QR" subtitle="El dinero llega a tu billetera virtual" size="lg">
      <div className="tp-modal-content">
        <p className="tp-modal-label" style={tituloConIcono}><QrCode size={15} />QR Bre-B · lo paga un cliente desde cualquier banco</p>
        {metodosQ.isLoading ? (
          <p>Cargando...</p>
        ) : !brebActivo ? (
          <p style={{ fontSize: 13, opacity: 0.75 }}>
            Bre-B aún no está activo en tu cuenta, así que todavía no puedes cobrar con QR. Escríbenos a soporte para activarlo.
          </p>
        ) : (!breb || brebVencido) ? (
          <>
            {brebVencido && <p style={{ fontSize: 13, opacity: 0.8 }}>El código QR venció. Genera uno nuevo para cobrar.</p>}
            {verificando && <p style={{ fontSize: 13, opacity: 0.8 }}>Verificando si el banco alcanzó a cobrar ese QR… si llega un pago, se acredita solo.</p>}
            <label className="tp-form-field">
              <span>Monto a cobrar (mínimo $1.000)</span>
              <input value={brebMonto} onChange={(e) => setBrebMonto(e.target.value.replaceAll(/\D/g, ''))} placeholder="Ej. 50000" inputMode="numeric" />
            </label>
            {vistaPrevia && vistaPrevia.comision > 0 && (
              <p style={{ fontSize: 13, opacity: 0.8 }}>
                El cliente paga ${Number(brebMonto).toLocaleString('es-CO')}. Se descuenta la comisión ({textoPct(tarifaBreb!.pct)} + ${tarifaBreb!.fija.toLocaleString('es-CO')}):
                a tu billetera llegan <strong>${vistaPrevia.neto.toLocaleString('es-CO')}</strong>.
              </p>
            )}
            <ThemeButton disabled={Number(brebMonto) < 1000 || brebMutation.isPending} onClick={() => { setBreb(null); brebMutation.mutate(); }}>
              <QrCode size={18} /> {brebMutation.isPending ? 'Generando QR...' : brebVencido ? 'Generar nuevo QR' : 'Generar QR Bre-B'}
            </ThemeButton>
          </>
        ) : (
          <>
            <img src={breb.qr} alt="Código QR de Bre-B" width={240} height={240} style={{ display: 'block', margin: '0 auto', background: '#fff', padding: 8, borderRadius: 12 }} />
            <p style={{ textAlign: 'center', fontSize: 15 }}><strong>${breb.monto.toLocaleString('es-CO')} COP</strong></p>
            {breb.comision > 0 && (
              <p style={{ textAlign: 'center', fontSize: 13, opacity: 0.85 }}>
                Comisión ${breb.comision.toLocaleString('es-CO')} · a tu billetera llegan <strong>${breb.neto.toLocaleString('es-CO')}</strong>
              </p>
            )}
            <p style={{ textAlign: 'center', fontSize: 13, opacity: 0.75 }}>
              El cliente abre la app de su banco, elige pagar con QR y lo escanea. Vence en {Math.floor(segundosRestantes / 60)}:{String(segundosRestantes % 60).padStart(2, '0')}. Esta pantalla avisa sola cuando llegue el pago.
            </p>
            <ThemeButton tone="secondary" disabled={cancelarBreb.isPending} onClick={() => cancelarBreb.mutate()}>
              {cancelarBreb.isPending ? 'Cancelando...' : 'Cancelar este QR'}
            </ThemeButton>
          </>
        )}

        <hr className="tp-divider" />

        <p className="tp-modal-label" style={tituloConIcono}><KeyRound size={15} />Mis llaves Bre-B · próximamente podrás cobrar con ellas</p>
        <p style={{ fontSize: 13, opacity: 0.7 }}>
          Guarda aquí las llaves Bre-B de tu negocio (celular, correo, documento o alfanumérica). Todavía no se usan para cobrar:
          las dejamos listas para cuando se active el cobro con llaves.
        </p>

        {llavesQ.isLoading ? <p>Cargando tus llaves...</p> : llaves.length === 0 ? (
          <p style={{ fontSize: 13, opacity: 0.7 }}>Aún no has guardado ninguna llave.</p>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {llaves.map((l) => (
              <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,.05)' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.valor}</strong>
                  <small style={{ opacity: 0.65 }}>{etiquetaTipo(l.tipo)}{l.alias ? ` · ${l.alias}` : ''} · Guardada</small>
                </div>
                {puedeEditar && (
                  <button type="button" aria-label={`Quitar la llave ${l.valor}`} disabled={quitarLlave.isPending}
                    onClick={() => { if (window.confirm(`¿Quitar la llave ${l.valor}?`)) quitarLlave.mutate(l.id); }}
                    style={{ background: 'transparent', border: 0, color: 'inherit', cursor: 'pointer', opacity: 0.7 }}>
                    <Trash2 size={18} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {puedeEditar ? (llenas ? (
          <p style={{ fontSize: 13, opacity: 0.7 }}>Llegaste al máximo de {llavesQ.data?.maximo} llaves. Quita una para agregar otra.</p>
        ) : (
          <>
            <label className="tp-form-field">
              <span>Tipo de llave</span>
              <select value={nuevaTipo} onChange={(e) => { setNuevaTipo(e.target.value as TipoLlave); setNuevaValor(''); }}>
                {TIPOS_LLAVE.map((t) => <option key={t.clave} value={t.clave}>{t.label}</option>)}
              </select>
            </label>
            <label className="tp-form-field">
              <span>Llave</span>
              <input value={nuevaValor} onChange={(e) => setNuevaValor(e.target.value)} placeholder={`Ej. ${ejemplo}`} />
            </label>
            <label className="tp-form-field">
              <span>Nombre para reconocerla (opcional)</span>
              <input value={nuevaAlias} onChange={(e) => setNuevaAlias(e.target.value)} maxLength={40} placeholder="Ej. Caja principal" />
            </label>
            <ThemeButton tone="secondary" disabled={nuevaValor.trim().length < 3 || guardarLlave.isPending} onClick={() => guardarLlave.mutate()}>
              <Plus size={18} /> {guardarLlave.isPending ? 'Guardando...' : 'Guardar llave'}
            </ThemeButton>
          </>
        )) : (
          <p style={{ fontSize: 13, opacity: 0.7 }}>Solo la cuenta principal de la empresa administra las llaves.</p>
        )}
      </div>
    </UserModal>
  );
}
