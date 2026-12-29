'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import { QrCode } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { kushkiApi } from '@/lib/api';
import { ThemeButton, UserModal } from '@/components/user/UserTheme';
import { useNoRecargar } from '@/lib/noRecargar';

export default function CobrarQrPage() {
  const queryClient = useQueryClient();
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const esDemo = useAuthStore((s) => !!s.user?.esDemo);
  // ── QR Bre-B (cualquier banco): lo genera Kushki con el Branch de la empresa ──
  // Solo se ofrece si Kushki confirma que Bre-B está activo en ese Branch.
  const metodosQ = useQuery({
    queryKey: ['kushki-metodos'],
    queryFn: async () => (await kushkiApi.metodos()).data as { breb: boolean; pruebas?: boolean; comisionBreb?: { pct: number; fija: number } },
    staleTime: 60_000,
    // Si Kushki no confirmó Bre-B (p. ej. no respondió), se vuelve a preguntar cada 20 s: la opción aparece sola al volver
    refetchInterval: (q) => (q.state.data?.breb ? false : 20_000),
  });
  const brebActivo = !!metodosQ.data?.breb;
  const [brebMonto, setBrebMonto] = useState('');
  const [breb, setBreb] = useState<{ qr: string; token: string; monto: number; venceEn: number; comision: number; neto: number } | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const segundosRestantes = breb ? Math.max(0, Math.ceil((breb.venceEn - ahora) / 1000)) : 0;
  const brebVencido = !!breb && segundosRestantes === 0;

  // Mientras el QR esté vigente se pregunta cada 4 s si el banco ya aprobó el pago; el servidor lo acredita igual
  // (conciliación cada 2 min) aunque esta pantalla se cierre.
  useEffect(() => {
    if (!breb || brebVencido) return;
    const reloj = setInterval(() => setAhora(Date.now()), 1000);
    let terminado = false;
    let enCurso = false;
    const consultar = async () => {
      if (terminado || enCurso) return;
      enCurso = true;
      try {
        const { data } = await kushkiApi.confirmarPSE(breb.token);
        if (terminado) return;
        if (data.estado === 'completado') {
          terminado = true;
          clearInterval(consulta);
          // Primero el aviso: actualizar el saldo no debe poder impedir que se vea
          toast.success(`Pago recibido: ${breb.monto.toLocaleString('es-CO')} COP`, { duration: 8000 });
          setBreb(null);
          setBrebMonto('');
          void queryClient.invalidateQueries();
          void refreshUser();
        } else if (data.estado === 'rechazado') {
          terminado = true;
          clearInterval(consulta);
          toast.error('El pago no fue autorizado. Genera un nuevo QR para intentarlo de nuevo');
          setBreb(null);
        }
      } catch { /* se reintenta en el siguiente ciclo */ } finally { enCurso = false; }
    };
    const consulta = setInterval(consultar, 4000);
    // Con la pantalla apagada o la app en segundo plano el navegador frena los relojes: al volver se pregunta de una vez
    const alVolver = () => { if (document.visibilityState === 'visible') { setAhora(Date.now()); void consultar(); } };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);
    return () => {
      terminado = true;
      clearInterval(reloj); clearInterval(consulta);
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', alVolver);
    };
  }, [breb, brebVencido, refreshUser, queryClient]);

  // Al vencer el contador se anula el QR también en Kushki (si no, el banco podría seguir dejándolo pagar). Si alguien alcanzó a pagarlo,
  // el servidor lo acredita igual.
  const tokenVencido = brebVencido ? breb?.token : undefined;
  useEffect(() => {
    if (!tokenVencido) return;
    kushkiApi.cancelarBreB(tokenVencido, 'vencido')
      .then(async ({ data }) => {
        if (data.estado === 'completado') {
          await refreshUser();
          void queryClient.invalidateQueries();
          toast.success('El pago llegó justo al vencer el QR; tu saldo fue actualizado');
        } else if (breb) {
          setVerificando({ token: breb.token, monto: breb.monto, hasta: Date.now() + 90_000 });
        }
      })
      .catch(() => { /* el servidor sigue vigilando el QR unas horas */ });
  }, [tokenVencido, refreshUser, queryClient]);

  // Después de cancelar o de que venza el QR, se sigue verificando 90 s si el banco alcanzó a cobrarlo (el servidor lo vigila 2 h más)
  const [verificando, setVerificando] = useState<{ token: string; monto: number; hasta: number } | null>(null);
  // Con un QR en pantalla (o verificándose) la app no se recarga sola al publicar una versión nueva: el QR desaparecería
  useNoRecargar(!!breb || !!verificando);
  useEffect(() => {
    if (!verificando) return;
    const consulta = setInterval(async () => {
      if (Date.now() > verificando.hasta) { setVerificando(null); return; }
      try {
        const { data } = await kushkiApi.confirmarPSE(verificando.token);
        if (data.estado === 'completado') {
          setVerificando(null);
          await refreshUser();
          void queryClient.invalidateQueries();
          toast.success(`Llegó un pago de ${verificando.monto.toLocaleString('es-CO')} COP de ese QR y ya quedó acreditado`, { duration: 10000 });
        }
      } catch { /* se reintenta */ }
    }, 4000);
    return () => clearInterval(consulta);
  }, [verificando, refreshUser, queryClient]);

  const brebMutation = useMutation({
    mutationFn: async () => {
      const data = (await kushkiApi.iniciarBreB(Number(brebMonto))).data as { qr: string | null; qrTexto?: string; token: string; expiraEnSegundos: number; comision: number; neto: number };
      // Cuenta demo: el servidor no pide un QR a Kushki; se dibuja uno de ejemplo aquí
      return { ...data, qr: data.qr ?? await QRCode.toDataURL(data.qrTexto ?? 'TrendPay demo', { margin: 1, width: 320 }) };
    },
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
        void queryClient.invalidateQueries();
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
    <UserModal title="Cobrar con QR" subtitle="El dinero llega a tu billetera virtual">
      <div className="tp-modal-content">
        {metodosQ.isLoading ? (
          <p className="tp-nota">Cargando…</p>
        ) : !brebActivo ? (
          <p className="tp-nota">
            Bre-B aún no está activo en tu cuenta, así que todavía no puedes cobrar con QR. Escríbenos a soporte para activarlo.
          </p>
        ) : (!breb || brebVencido) ? (
          <div className="tp-columnas">
            <div className="tp-modal-content">
            <p className="tp-nota">Con QR Bre-B tu cliente paga desde cualquier banco</p>
            {brebVencido && <p className="tp-nota">El código QR venció. Genera uno nuevo para cobrar.</p>}
            {verificando && <p className="tp-nota">Verificando si el banco alcanzó a cobrar ese QR… si llega un pago, se acredita solo.</p>}
            <label className="tp-form-field">
              <span>Monto a cobrar (mínimo $1.000)</span>
              <input value={brebMonto ? Number(brebMonto).toLocaleString('es-CO') : ''} onChange={(e) => setBrebMonto(e.target.value.replaceAll(/\D/g, '').slice(0, 10).replace(/^0+/, ''))} placeholder="Ej. 50.000" inputMode="numeric" />
            </label>
            <ThemeButton disabled={Number(brebMonto) < 1000 || brebMutation.isPending} onClick={() => { setBreb(null); brebMutation.mutate(); }}>
              <QrCode size={18} /> {brebMutation.isPending ? 'Generando QR…' : brebVencido ? 'Generar nuevo QR' : 'Generar QR Bre-B'}
            </ThemeButton>
            </div>
            <div className="tp-qr-espera"><QrCode size={48} strokeWidth={1} /><span>El código aparecerá aquí para que tu cliente lo escanee</span></div>
          </div>
        ) : (
          <div className="tp-columnas">
            <div className="tp-col-qr"><img src={breb.qr} alt="Código QR de Bre-B" className="tp-cobro-qr" /></div>
            <div className="tp-modal-content">
            <p className="tp-cobro-monto">${breb.monto.toLocaleString('es-CO')} <span>COP</span></p>
            {esDemo && <p className="tp-nota" style={{ textAlign: 'center' }}>Cuenta demo: este QR es de ejemplo y el pago ficticio llega solo en unos segundos.</p>}
            <ThemeButton tone="secondary" disabled={cancelarBreb.isPending} onClick={() => cancelarBreb.mutate()}>
              {cancelarBreb.isPending ? 'Cancelando…' : 'Cancelar este QR'}
            </ThemeButton>
            </div>
          </div>
        )}
      </div>
    </UserModal>
  );
}
