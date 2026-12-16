'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { PlayCircle, RotateCcw, Store } from 'lucide-react';
import { demoApi } from '@/lib/api';
import { Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';

type CuentaDemo = { id: string; cedula: string; nombre: string; correo: string; saldo: number; creada: string; sedes: { cedula: string; nombre: string }[] };

// Cuenta demo: una empresa con dinero ficticio para mostrarle la aplicación a clientes nuevos. No aparece en ninguna otra
// pantalla del panel ni en sus cifras, y nada de lo que se hace en ella llega a Kushki ni a un banco.
export default function DemoPage() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['admin-demo'], queryFn: async () => (await demoApi.cuentas()).data.cuentas as CuentaDemo[] });
  const cuentas = data ?? [];
  const [form, setForm] = useState({ cedula: '', nombre: '', correo: '', pin: '' });

  const crear = useMutation({
    mutationFn: async () => (await demoApi.crear(form)).data,
    onSuccess: (d) => { toast.success(d.mensaje); setForm({ cedula: '', nombre: '', correo: '', pin: '' }); queryClient.setQueryData(['admin-demo'], d.cuentas); },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo crear la cuenta demo'),
  });
  const reiniciar = useMutation({
    mutationFn: async (id: string) => (await demoApi.reiniciarAdmin(id)).data,
    onSuccess: (d) => { toast.success(d.mensaje); queryClient.setQueryData(['admin-demo'], d.cuentas); },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo reiniciar la cuenta demo'),
  });

  const valido = /^\d{6,18}$/.test(form.cedula) && form.nombre.trim().length >= 3 && /\S+@\S+\.\S+/.test(form.correo) && /^\d{4}$/.test(form.pin);
  const campo = { width: '100%', background: 'rgba(var(--adm-card-rgb),.7)', border: '1.5px solid rgba(133,46,199,.3)', borderRadius: 10, padding: '9px 12px', fontSize: 14, color: 'var(--adm-text)', outline: 'none' } as const;
  const etiqueta = { display: 'block', fontSize: 12, color: 'var(--adm-muted)', marginBottom: 6 } as const;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <Panel>
        <PanelHeader title="Cuenta demo" icon={<PlayCircle size={16} />} />
        <div style={{ padding: '16px 20px', fontSize: 13, color: 'var(--adm-muted)', lineHeight: 1.6 }}>
          Una empresa de ejemplo con dinero ficticio, para mostrarle la aplicación a clientes nuevos. Trae dos tiendas (Tienda Centro y Tienda Norte),
          tres datáfonos y dos semanas de ventas de ejemplo. En ella los cobros con QR y con datáfono se pagan solos a los pocos segundos y los retiros
          quedan enviados sin tocar ningún banco. No aparece en el Dashboard ni en ninguna otra pantalla del panel, y no puede enviarle dinero a
          cuentas reales ni recibirlo de ellas.
        </div>
      </Panel>

      {isLoading ? null : cuentas.length > 0 && (
        <Panel>
          <PanelHeader title="Cuentas demo" icon={<Store size={16} />} />
          <div style={{ padding: '8px 20px 16px', display: 'grid', gap: 14 }}>
            {cuentas.map((c) => (
              <div key={c.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', justifyContent: 'space-between', paddingTop: 12, borderTop: '1px solid rgba(133,46,199,.12)' }}>
                <div style={{ fontSize: 13, lineHeight: 1.7 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--adm-text)' }}>{c.nombre} · saldo ficticio {fmt(c.saldo)}</div>
                  <div>Cuenta principal: cédula <strong>{c.cedula}</strong></div>
                  {c.sedes.map((s) => <div key={s.cedula}>{s.nombre}: cédula <strong>{s.cedula}</strong></div>)}
                  <div style={{ color: 'var(--adm-muted)' }}>Todas entran con el PIN que elegiste al crearla.</div>
                </div>
                <Btn disabled={reiniciar.isPending} onClick={() => { if (globalThis.confirm(`¿Reiniciar «${c.nombre}»? Se borra lo que se hizo en ella y vuelve el historial de ejemplo.`)) reiniciar.mutate(c.id); }}>
                  <RotateCcw size={14} /> {reiniciar.isPending && reiniciar.variables === c.id ? 'Reiniciando…' : 'Reiniciar demo'}
                </Btn>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel>
        <PanelHeader title="Crear cuenta demo" icon={<PlayCircle size={16} />} />
        <div style={{ padding: '16px 20px', display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <label><span style={etiqueta}>Nombre de la empresa</span>
            <input style={campo} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Café La Esquina" />
          </label>
          <label><span style={etiqueta}>Cédula / NIT para entrar</span>
            <input style={campo} inputMode="numeric" value={form.cedula} onChange={(e) => setForm({ ...form, cedula: e.target.value.replace(/\D/g, '') })} placeholder="Solo números" />
          </label>
          <label><span style={etiqueta}>Correo</span>
            <input style={campo} type="email" value={form.correo} onChange={(e) => setForm({ ...form, correo: e.target.value })} />
          </label>
          <label><span style={etiqueta}>PIN de 4 dígitos</span>
            <input style={campo} type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
          </label>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Btn variant="primary" disabled={!valido || crear.isPending} onClick={() => crear.mutate()}>
            {crear.isPending ? 'Creando…' : 'Crear cuenta demo'}
          </Btn>
          <span style={{ fontSize: 12, color: 'var(--adm-muted)' }}>
            Las tiendas usan la misma cédula terminada en 01 y 02{form.cedula ? ` (${form.cedula}01 y ${form.cedula}02)` : ''}, con el mismo PIN.
          </span>
        </div>
      </Panel>
    </div>
  );
}
