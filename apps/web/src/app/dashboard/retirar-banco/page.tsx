'use client';

import { useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useRouter } from 'next/navigation';
import { Building2, Plus } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { bankAccountsApi, withdrawalsApi } from '@/lib/api';
import { AmountPicker, BankAccountFields, ThemeButton, UserModal, fmtCOP, useBanksList } from '@/components/user/UserTheme';

export default function RetirarBancoPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const refreshUser = useAuthStore((s) => s.refreshUser);

  const [bancoId, setBancoId] = useState('');
  const [tipoCuenta, setTipoCuenta] = useState('ahorros');
  const [numeroCuenta, setNumeroCuenta] = useState('');
  const [nombreTitular, setNombreTitular] = useState(user?.nombre || '');
  const [cedulaTitular, setCedulaTitular] = useState(user?.cedula || '');
  const [amount, setAmount] = useState(0);
  const [concepto, setConcepto] = useState('');
  const [destino, setDestino] = useState(''); // id de una cuenta inscrita, u 'otra' para escribir los datos
  const [pin, setPin] = useState('');

  // Si el retiro de esta cuenta sale directo por Kushki (sin aprobación de TrendPay) se pide el PIN para confirmarlo
  const { data: modo } = useQuery({
    queryKey: ['retiro-modo', user?.id],
    queryFn: () => withdrawalsApi.modo(),
    select: (res) => res.data,
    staleTime: 60_000,
  });
  const directo = !!modo?.directo;
  // Tope diario de la empresa (la cuenta demo no tiene)
  const disponibleHoy: number | undefined = modo?.disponibleHoy;

  const { data: bancos } = useBanksList();

  // Cuentas inscritas en "Mis bancos": se elige una sin volver a escribir los datos
  const { data: inscritas, isLoading: cargandoInscritas } = useQuery({
    queryKey: ['bank-accounts'],
    queryFn: () => bankAccountsApi.list(),
    select: (res) => res.data.cuentas as any[],
  });
  const hayInscritas = !!inscritas?.length;
  const inscrita = inscritas?.find((c) => c.id === destino);
  const escribirDatos = !cargandoInscritas && (!hayInscritas || destino === 'otra');

  const banco = (bancos || []).find((b: any) => b.id === bancoId);
  const nombreBanco: string | undefined = inscrita ? inscrita.bancoNombre : escribirDatos ? banco?.nombre : undefined;

  const withdrawMutation = useMutation({
    mutationFn: () => withdrawalsApi.create({
      ...(inscrita ? { cuentaId: inscrita.id } : { bancoNombre: banco?.nombre, tipoCuenta, numeroCuenta, cedulaTitular, nombreTitular }),
      monto: amount,
      concepto: concepto.trim(),
      ...(directo ? { pin } : {}),
    }),
    onSuccess: async ({ data }) => {
      setPin('');
      await refreshUser();
      void queryClient.invalidateQueries({ queryKey: ['retiro-modo'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet-history-home'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet-history-full'] });
      toast.success(data.mensaje || 'Solicitud de retiro creada');
      router.push('/dashboard/historial');
    },
    onError: async (err: any) => {
      setPin('');
      toast.error(err.response?.data?.mensaje || 'No se pudo crear el retiro', { duration: 8000 });
      await refreshUser(); // si el envío falló y se devolvió el saldo, se ve al instante
    },
  });

  function withdraw() {
    if (!inscrita) {
      if (!bancoId) return toast.error('Selecciona un banco');
      if (!numeroCuenta || numeroCuenta.length < 4) return toast.error('Ingresa el número de cuenta');
      if (!nombreTitular) return toast.error('Ingresa el nombre del titular');
      if (!cedulaTitular) return toast.error('Ingresa la cédula del titular');
    }
    if (!amount) return toast.error('Selecciona un monto');
    if (typeof user?.saldo === 'number' && amount > user.saldo) return toast.error('Saldo insuficiente');
    if (disponibleHoy !== undefined && amount > disponibleHoy) return toast.error(`Hoy puedes retirar hasta ${fmtCOP(disponibleHoy)}: el límite diario es ${fmtCOP(modo.limiteDiario)}`);
    if (concepto.trim().length < 3) return toast.error('Escribe el concepto del retiro');
    if (directo && !/^\d{4}$/.test(pin)) return toast.error('Ingresa tu PIN de 4 dígitos');
    withdrawMutation.mutate();
  }

  let ctaLabel: string;
  if (withdrawMutation.isPending) ctaLabel = 'Enviando…';
  else if (nombreBanco) ctaLabel = `Retirar a ${nombreBanco}`;
  else ctaLabel = hayInscritas && destino !== 'otra' ? 'Elige una cuenta' : 'Selecciona un banco';

  return (
    <UserModal title="Retirar a banco" subtitle={directo ? 'Sale de inmediato por transferencia ACH; el banco puede tardar hasta 72 h hábiles' : 'Se envía por transferencia ACH; puede tardar hasta 72 h hábiles según tu banco'}>
      <div className="tp-columnas">
        <div className="tp-modal-content">
        <div className="tp-cifra-panel tp-cifra-suelta"><span>Saldo disponible</span><strong>{fmtCOP(user?.saldo)}</strong><small>Sin comisión{disponibleHoy !== undefined && ` · Hoy puedes retirar hasta ${fmtCOP(disponibleHoy)} (límite diario ${fmtCOP(modo.limiteDiario)})`}</small></div>

        {cargandoInscritas && <p className="tp-empty">Cargando tus cuentas…</p>}
        {hayInscritas && (
          <fieldset className="tp-cuentas-destino">
            <legend className="tp-modal-label">Cuenta de destino</legend>
            {inscritas.map((c) => (
              <label key={c.id} className="tp-cuenta-destino">
                <input type="radio" name="destino" checked={destino === c.id} onChange={() => setDestino(c.id)} />
                <span className="tp-bank-logo">{c.bancoNombre.slice(0, 2).toUpperCase()}</span>
                <span>
                  <strong>{c.alias || c.bancoNombre}</strong>
                  <small>{c.bancoNombre} · {c.tipoCuenta} · {c.numeroCuentaMasked}</small>
                  <small>{c.nombreTitular}</small>
                </span>
              </label>
            ))}
            <label className="tp-cuenta-destino">
              <input type="radio" name="destino" checked={destino === 'otra'} onChange={() => setDestino('otra')} />
              <span className="tp-bank-logo"><Plus size={16} /></span>
              <span><strong>Otra cuenta</strong><small>Escribir los datos para este retiro</small></span>
            </label>
          </fieldset>
        )}

        {escribirDatos && <BankAccountFields
          bancos={bancos || []}
          label="Banco de destino"
          bancoId={bancoId}
          setBancoId={setBancoId}
          tipoCuenta={tipoCuenta}
          setTipoCuenta={setTipoCuenta}
          numeroCuenta={numeroCuenta}
          setNumeroCuenta={setNumeroCuenta}
          nombreTitular={nombreTitular}
          setNombreTitular={setNombreTitular}
          cedulaTitular={cedulaTitular}
          setCedulaTitular={setCedulaTitular}
        />}
        {!cargandoInscritas && !hayInscritas && <small>¿Retiras seguido a la misma cuenta? <Link href="/dashboard/bancos/nuevo">Inscríbela</Link> y la próxima vez solo la eliges.</small>}

        </div>
        <div className="tp-modal-content">
        <AmountPicker value={amount} setValue={setAmount} options={[5000, 10000, 20000, 50000, 100000, 200000]} />
        <label className="tp-form-field">
          <span>Concepto (obligatorio)</span>
          <input value={concepto} maxLength={100} required onChange={(e) => setConcepto(e.target.value)} placeholder="Ej. Pago a proveedor, nómina" />
        </label>
        {directo && (
          <label className="tp-form-field">
            <span>Tu PIN para confirmar el retiro</span>
            <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replaceAll(/\D/g, ''))} placeholder="••••" />
          </label>
        )}
        <ThemeButton disabled={!nombreBanco || withdrawMutation.isPending} onClick={withdraw}>
          <Building2 size={18} /> {ctaLabel}
        </ThemeButton>
        </div>
      </div>
    </UserModal>
  );
}
