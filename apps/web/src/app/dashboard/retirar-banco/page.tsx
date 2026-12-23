'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useRouter } from 'next/navigation';
import { Building2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { withdrawalsApi } from '@/lib/api';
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

  const banco = (bancos || []).find((b: any) => b.id === bancoId);

  const withdrawMutation = useMutation({
    mutationFn: () => withdrawalsApi.create({
      bancoNombre: banco?.nombre,
      tipoCuenta,
      numeroCuenta,
      cedulaTitular,
      nombreTitular,
      monto: amount,
      ...(directo ? { pin } : {}),
    }),
    onSuccess: async ({ data }) => {
      setPin('');
      await refreshUser();
      queryClient.invalidateQueries({ queryKey: ['retiro-modo'] });
      queryClient.invalidateQueries({ queryKey: ['wallet-history-home'] });
      queryClient.invalidateQueries({ queryKey: ['wallet-history-full'] });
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
    if (!bancoId) return toast.error('Selecciona un banco');
    if (!numeroCuenta || numeroCuenta.length < 4) return toast.error('Ingresa el número de cuenta');
    if (!nombreTitular) return toast.error('Ingresa el nombre del titular');
    if (!cedulaTitular) return toast.error('Ingresa la cédula del titular');
    if (!amount) return toast.error('Selecciona un monto');
    if (typeof user?.saldo === 'number' && amount > user.saldo) return toast.error('Saldo insuficiente');
    if (disponibleHoy !== undefined && amount > disponibleHoy) return toast.error(`Hoy puedes retirar hasta ${fmtCOP(disponibleHoy)}: el límite diario es ${fmtCOP(modo.limiteDiario)}`);
    if (directo && !/^\d{4}$/.test(pin)) return toast.error('Ingresa tu PIN de 4 dígitos');
    withdrawMutation.mutate();
  }

  let ctaLabel: string;
  if (withdrawMutation.isPending) ctaLabel = 'Enviando…';
  else if (banco) ctaLabel = `Retirar a ${banco.nombre}`;
  else ctaLabel = 'Selecciona un banco';

  return (
    <UserModal title="Retirar a banco" subtitle={directo ? 'Sale de inmediato por transferencia ACH; el banco puede tardar hasta 72 h hábiles' : 'Se envía por transferencia ACH; puede tardar hasta 72 h hábiles según tu banco'}>
      <div className="tp-columnas">
        <div className="tp-modal-content">
        <div className="tp-cifra-panel tp-cifra-suelta"><span>Saldo disponible</span><strong>{fmtCOP(user?.saldo)}</strong><small>Sin comisión{disponibleHoy !== undefined && ` · Hoy puedes retirar hasta ${fmtCOP(disponibleHoy)} (límite diario ${fmtCOP(modo.limiteDiario)})`}</small></div>

        <BankAccountFields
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
        />

        </div>
        <div className="tp-modal-content">
        <AmountPicker value={amount} setValue={setAmount} options={[5000, 10000, 20000, 50000, 100000, 200000]} />
        {directo && (
          <label className="tp-form-field">
            <span>Tu PIN para confirmar el retiro</span>
            <input type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replaceAll(/\D/g, ''))} placeholder="••••" />
          </label>
        )}
        <ThemeButton disabled={!bancoId || withdrawMutation.isPending} onClick={withdraw}>
          <Building2 size={18} /> {ctaLabel}
        </ThemeButton>
        </div>
      </div>
    </UserModal>
  );
}
