'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { RotateCcw, Trash2 } from 'lucide-react';
import { demoApi } from '@/lib/api';
import { Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';

type CuentaDemo = { id: string; cedula: string; nombre: string; correo: string; saldo: number; creada: string; sedes: { cedula: string; nombre: string }[] };

// Cuenta demo: una empresa con dinero ficticio para mostrarle la aplicación a clientes nuevos. No aparece en ninguna otra
// pantalla del panel ni en sus cifras, y nada de lo que se hace en ella llega a Kushki ni a un banco.
export default function DemoPage() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['admin-demo'], queryFn: async () => (await demoApi.cuentas()).data.cuentas as CuentaDemo[] });
  const cuentas = data ?? [];
  const [form, setForm] = useState({ cedula: '', nombre: '', pin: '' });

  const crear = useMutation({
    mutationFn: async () => (await demoApi.crear(form)).data,
    onSuccess: (d) => { toast.success(d.mensaje); setForm({ cedula: '', nombre: '', pin: '' }); queryClient.setQueryData(['admin-demo'], d.cuentas); },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo crear la cuenta demo'),
  });
  const reiniciar = useMutation({
    mutationFn: async (id: string) => (await demoApi.reiniciarAdmin(id)).data,
    onSuccess: (d) => { toast.success(d.mensaje); queryClient.setQueryData(['admin-demo'], d.cuentas); },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo reiniciar la cuenta demo'),
  });

  const eliminar = useMutation({
    mutationFn: async (id: string) => (await demoApi.eliminarAdmin(id)).data,
    onSuccess: (d) => { toast.success(d.mensaje); queryClient.setQueryData(['admin-demo'], d.cuentas); },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudo eliminar la cuenta demo'),
  });
  const ocupado = reiniciar.isPending || eliminar.isPending;

  const valido = /^\d{6,18}$/.test(form.cedula) && form.nombre.trim().length >= 3 && /^\d{4}$/.test(form.pin);

  return (
    <div className="adm-pila">
      <Panel>
        <PanelHeader title="Cuenta demo" />
        <div className="adm-texto">
          Una empresa de ejemplo con dinero ficticio, para mostrarle la aplicación a clientes nuevos. Trae una tienda (Tienda Centro),
          dos datáfonos y dos semanas de ventas de ejemplo. En ella los cobros con QR y con datáfono se pagan solos a los pocos segundos y los retiros
          quedan enviados sin tocar ningún banco. No aparece en el Dashboard ni en ninguna otra pantalla del panel, y no puede enviarle dinero a
          cuentas reales ni recibirlo de ellas.
        </div>
      </Panel>

      {isLoading ? null : cuentas.length > 0 && (
        <Panel>
          <PanelHeader title="Cuentas demo" />
          <div className="adm-filas adm-filas-apila">
            {cuentas.map((c) => (
              <div key={c.id}>
                <div>
                  <strong>{c.nombre} · saldo ficticio {fmt(c.saldo)}</strong>
                  <small>Cuenta principal: cédula {c.cedula}</small>
                  {c.sedes.map((s) => <small key={s.cedula}>{s.nombre}: cédula {s.cedula}</small>)}
                  <small>Las dos entran con el PIN que elegiste al crearla.</small>
                </div>
                <div className="adm-filas-botones">
                <Btn disabled={ocupado} onClick={() => { if (globalThis.confirm(`¿Reiniciar «${c.nombre}»? Se borra lo que se hizo en ella y vuelve el historial de ejemplo.`)) reiniciar.mutate(c.id); }}>
                  <RotateCcw size={16} /> {reiniciar.isPending && reiniciar.variables === c.id ? 'Reiniciando…' : 'Reiniciar demo'}
                </Btn>
                <Btn variant="danger" disabled={ocupado} onClick={() => { if (globalThis.confirm(`¿Eliminar «${c.nombre}» (cédula ${c.cedula}) y su tienda? Se borran con todos sus movimientos de ejemplo y no se puede deshacer.`)) eliminar.mutate(c.id); }}>
                  <Trash2 size={16} /> {eliminar.isPending && eliminar.variables === c.id ? 'Eliminando…' : 'Eliminar'}
                </Btn>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel>
        <PanelHeader title="Crear cuenta demo" />
        <div className="adm-cuerpo" style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <label><span className="adm-rotulo">Nombre de la empresa</span>
            <input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Café La Esquina" />
          </label>
          <label><span className="adm-rotulo">Cédula / NIT para entrar</span>
            <input inputMode="numeric" value={form.cedula} onChange={(e) => setForm({ ...form, cedula: e.target.value.replace(/\D/g, '') })} placeholder="Solo números" />
          </label>
          <label><span className="adm-rotulo">PIN de 4 dígitos</span>
            <input type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
          </label>
        </div>
        <div className="adm-cuerpo adm-filas-botones" style={{ alignItems: 'center' }}>
          <Btn variant="primary" disabled={!valido || crear.isPending} onClick={() => crear.mutate()}>
            {crear.isPending ? 'Creando…' : 'Crear cuenta demo'}
          </Btn>
          <span className="adm-suave">
            La tienda usa la misma cédula terminada en 01{form.cedula ? ` (${form.cedula}01)` : ''}, con el mismo PIN.
          </span>
        </div>
      </Panel>
    </div>
  );
}
