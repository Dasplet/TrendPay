'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { MetricCard, Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { CircleDollarSign, Percent, BarChart3, PieChart, Settings2, Check } from 'lucide-react';

export default function ComisionesPage() {
  const { data } = useQuery({ queryKey:['admin-metrics'], queryFn:()=>adminApi.metrics(), select:d=>d.data });

  const m   = data?.metricas || {};
  const queryClient = useQueryClient();
  // Las cifras vigentes salen del servidor; lo que se escribe en las casillas solo se guarda al pulsar "Guardar comisión"
  const { data: com } = useQuery({ queryKey:['admin-comision'], queryFn:()=>adminApi.comision(), select:d=>({ pct:Number(d.data.comisionPct), breb:Number(d.data.comisionBrebPct), fija:Number(d.data.comisionFija) }) });
  const vigente = { pct: com?.pct ?? m.comision_pct ?? 3, breb: com?.breb ?? 0, fija: com?.fija ?? m.comision_fija ?? 0 };
  const [editado, setEditado] = useState<{ pct?: string; breb?: string; fija?: string }>({});
  const escrito = { pct: editado.pct ?? String(vigente.pct), breb: editado.breb ?? String(vigente.breb), fija: editado.fija ?? String(vigente.fija) };
  const num = (v: string) => Number.parseFloat(v.replace(',', '.'));
  const valido = (v: string, max: number) => v.trim() !== '' && Number.isFinite(num(v)) && num(v) >= 0 && num(v) <= max;
  const todoValido = valido(escrito.pct, 20) && valido(escrito.breb, 20) && valido(escrito.fija, 100000);
  const hayCambios = num(escrito.pct) !== vigente.pct || num(escrito.breb) !== vigente.breb || num(escrito.fija) !== vigente.fija;
  const guardar = useMutation({
    mutationFn: () => adminApi.guardarComision({ comisionPct: num(escrito.pct), comisionBrebPct: num(escrito.breb), comisionFija: Math.round(num(escrito.fija)) }),
    onSuccess: ({ data: r }) => {
      toast.success(`Comisión guardada: ${r.comisionPct}% + ${fmt(r.comisionFija)}`);
      setEditado({});
      queryClient.invalidateQueries({ queryKey:['admin-comision'] });
      queryClient.invalidateQueries({ queryKey:['admin-metrics'] });
    },
    onError: (e:any) => toast.error(e.response?.data?.mensaje || 'No se pudo guardar la comisión'),
  });
  const campo = { width:90, background:'rgba(var(--adm-card-rgb),.7)', border:'1.5px solid rgba(133,46,199,.3)', borderRadius:10, padding:'8px 12px', fontSize:20, fontWeight:700, color:'var(--adm-text)', outline:'none', textAlign:'center' as const };
  const fila = { display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, marginBottom:14 };

  // Calculado en el servidor sobre TODAS las operaciones exitosas: la suma cuadra con el total de arriba
  const orden = ['datafono', 'qr', 'web', 'consigna', 'envio', 'cobro', 'retiro', 'otros'];
  const bycat: Record<string,number> = Object.fromEntries(
    Object.entries((m.comisiones_por_tipo || {}) as Record<string, number>)
      .filter(([, v]) => Math.round(v) !== 0)
      .sort(([a], [b]) => orden.indexOf(a) - orden.indexOf(b)),
  );

  const catLabels: Record<string,string> = { datafono:'Datáfonos', qr:'Cobros por QR Bre-B', web:'Página web y Smartlinks', consigna:'Recargas con tarjeta y PSE', envio:'Envíos', cobro:'Cobros', retiro:'Retiros', otros:'Otros' };

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:16 }}>
      <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:14 }}>
        <MetricCard icon={<CircleDollarSign size={22} />} value={fmt(m.total_comisiones||0)} label="Total comisiones cobradas" color="#6CC998" bg="rgba(108,201,152,.2)" />
        <MetricCard icon={<Percent size={22} />} value={`${vigente.pct}% + ${fmt(vigente.fija)}`} label="Tarifa actual (% + parte fija)" color="#852EC7" bg="rgba(133,46,199,.2)" />
        <MetricCard icon={<BarChart3 size={22} />} value={fmt(m.total_volumen||0)} label="Volumen base para comisión" color="#d4a017" bg="rgba(212,160,23,.2)" />
      </div>

      <div style={{ display:'grid', gridTemplateColumns:'1.6fr 1fr', gap:14 }}>
        <Panel>
          <PanelHeader title="Comisión por categoría" icon={<PieChart size={16} />} />
          <div style={{ padding:'8px 0' }}>
            {Object.entries(bycat).map(([cat, val]) => (
              <div key={cat} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'14px 20px', borderBottom:'1px solid rgba(var(--adm-fg-rgb),.04)' }}>
                <span style={{ fontSize:14, color:'rgba(var(--adm-fg-rgb),.8)' }}>{catLabels[cat]||cat}</span>
                <span style={{ fontSize:16, fontWeight:700, color:'#6CC998' }}>{fmt(val)}</span>
              </div>
            ))}
            {Object.keys(bycat).length === 0 && (
              <div style={{ textAlign:'center', padding:32, color:'rgba(var(--adm-fg-rgb),.3)', fontSize:13 }}>Sin datos de comisiones</div>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Configurar comisión" icon={<Settings2 size={16} />} />
          <div style={{ padding:20 }}>
            <div style={{ fontSize:13, color:'var(--adm-muted)', marginBottom:16 }}>La comisión es un porcentaje del monto más una <strong>parte fija en pesos</strong>, igual para todos los medios de pago. En recargas con tarjeta y PSE se cobra encima del monto; en los cobros por QR Bre-B y con datáfono se descuenta de lo cobrado. Los retiros no llevan comisión. El porcentaje de los datáfonos se configura en Admin → Datáfonos.</div>
            <div style={fila}>
              <span style={{ fontSize:13 }}>Tarjeta, PSE y envíos</span>
              <span><input type="number" value={escrito.pct} onChange={e => setEditado(v => ({ ...v, pct:e.target.value }))} min={0} max={20} step={0.1} style={campo} /> <b>%</b></span>
            </div>
            <div style={fila}>
              <span style={{ fontSize:13 }}>Cobros por QR Bre-B</span>
              <span><input type="number" value={escrito.breb} onChange={e => setEditado(v => ({ ...v, breb:e.target.value }))} min={0} max={20} step={0.1} style={campo} /> <b>%</b></span>
            </div>
            <div style={{ ...fila, marginBottom:20 }}>
              <span style={{ fontSize:13 }}>Parte fija (todos los medios)</span>
              <span><b>$</b> <input type="number" value={escrito.fija} onChange={e => setEditado(v => ({ ...v, fija:e.target.value }))} min={0} max={100000} step={50} style={{ ...campo, width:100 }} /></span>
            </div>
            {!todoValido && <div style={{ fontSize:12, color:'#C0392B', marginBottom:10 }}>Los porcentajes van entre 0 y 20, y la parte fija entre $0 y $100.000.</div>}
            <Btn variant="primary" style={{ width:'100%', justifyContent:'center' }} disabled={!todoValido || !hayCambios || guardar.isPending} onClick={() => guardar.mutate()}>
              <Check size={14} /> {guardar.isPending ? 'Guardando…' : 'Guardar comisión'}
            </Btn>
            <div style={{ fontSize:11, color:'rgba(var(--adm-fg-rgb),.3)', textAlign:'center', marginTop:10 }}>
              Aplica a las operaciones nuevas; las ya hechas conservan la comisión con la que se cobraron.
            </div>
          </div>
        </Panel>
      </div>

      <TarifasKushki />
    </div>
  );
}

// ── Tarifas de Kushki: lo que Kushki le cobra a TrendPay por operación (% + fijo). Con ellas el dashboard calcula la rentabilidad. ──
const CANALES: { clave: 'datafono' | 'breb' | 'tarjeta' | 'pse' | 'payout'; label: string; ayuda: string }[] = [
  { clave: 'datafono', label: 'Datáfono (tarjeta presente)', ayuda: 'Ventas con los datáfonos Kushki ONE' },
  { clave: 'breb', label: 'Transfer In · Bre-B', ayuda: 'Cobros por QR Bre-B' },
  { clave: 'tarjeta', label: 'Tarjeta en línea', ayuda: 'Página web, Smartlinks y recargas con tarjeta' },
  { clave: 'pse', label: 'Transfer In · PSE', ayuda: 'Recargas por PSE' },
  { clave: 'payout', label: 'PayOut (retiros)', ayuda: 'Cada retiro enviado por Kushki' },
];

function TarifasKushki() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin-tarifas-kushki'], queryFn: () => adminApi.tarifasKushki(), select: (d) => d.data.tarifas });
  const [escrito, setEscrito] = useState<Record<string, { pct: string; fija: string }> | null>(null);
  const [iva, setIva] = useState<string | null>(null);
  const desdeServidor = (): Record<string, { pct: string; fija: string }> => Object.fromEntries(CANALES.map((c) => [c.clave, data?.[c.clave] ? { pct: String(data[c.clave].pct), fija: String(data[c.clave].fija) } : { pct: '', fija: '' }]));
  const valores = escrito ?? desdeServidor();
  const ivaTxt = iva ?? String(data?.ivaPct ?? 0);
  const num = (v: string) => Number.parseFloat(v.replace(',', '.'));
  // Una fila vacía = sin tarifa (su costo no se calcula). Si se escribe algo, deben estar los dos números.
  const filaValida = (f: { pct: string; fija: string }) => (f.pct.trim() === '' && f.fija.trim() === '') || (num(f.pct) >= 0 && num(f.pct) <= 20 && num(f.fija || '0') >= 0 && num(f.fija || '0') <= 100000 && f.pct.trim() !== '');
  const todoValido = CANALES.every((c) => filaValida(valores[c.clave])) && num(ivaTxt) >= 0 && num(ivaTxt) <= 30;
  const guardar = useMutation({
    mutationFn: () => adminApi.guardarTarifasKushki({
      ...Object.fromEntries(CANALES.map((c) => { const f = valores[c.clave]; return [c.clave, f.pct.trim() === '' ? null : { pct: num(f.pct), fija: Math.round(num(f.fija || '0')) }]; })),
      ivaPct: num(ivaTxt),
    }),
    onSuccess: () => {
      toast.success('Tarifas de Kushki guardadas');
      setEscrito(null); setIva(null);
      queryClient.invalidateQueries({ queryKey: ['admin-tarifas-kushki'] });
      queryClient.invalidateQueries({ queryKey: ['admin-rentabilidad'] });
    },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudieron guardar las tarifas'),
  });
  const campo = { width: 80, background: 'rgba(var(--adm-card-rgb),.7)', border: '1.5px solid rgba(133,46,199,.3)', borderRadius: 10, padding: '7px 10px', fontSize: 14, fontWeight: 700, color: 'var(--adm-text)', outline: 'none', textAlign: 'center' as const };
  const cambiar = (clave: string, campoDe: 'pct' | 'fija', v: string) => setEscrito({ ...valores, [clave]: { ...valores[clave], [campoDe]: v } });
  return (
    <Panel>
      <PanelHeader title="Tarifas de Kushki" icon={<Settings2 size={16} />} />
      <div style={{ padding: 20 }}>
        <div style={{ fontSize: 13, color: 'var(--adm-muted)', marginBottom: 16 }}>
          Lo que <strong>Kushki le cobra a TrendPay</strong> por cada operación: un porcentaje del valor más un fijo en pesos. Con estas cifras el
          dashboard calcula la rentabilidad (comisión de TrendPay − lo que cobra Kushki). Deja la fila vacía si aún no conoces la tarifa.
        </div>
        {CANALES.map((c) => (
          <div key={c.clave} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '10px 0', borderBottom: '1px solid rgba(var(--adm-fg-rgb),.05)' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{c.label}</div>
              <div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>{c.ayuda}</div>
            </div>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input aria-label={`${c.label}: porcentaje`} inputMode="decimal" placeholder="—" value={valores[c.clave].pct} onChange={(e) => cambiar(c.clave, 'pct', e.target.value)} style={campo} /> <b>%</b>
              <b style={{ marginLeft: 6 }}>+ $</b>
              <input aria-label={`${c.label}: valor fijo`} inputMode="numeric" placeholder="—" value={valores[c.clave].fija} onChange={(e) => cambiar(c.clave, 'fija', e.target.value.replace(/\D/g, ''))} style={{ ...campo, width: 90 }} />
            </span>
          </div>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 0 18px' }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>IVA sobre la tarifa de Kushki</div>
            <div style={{ fontSize: 11, color: 'var(--adm-muted)' }}>0 si las tarifas ya incluyen el IVA</div>
          </div>
          <span style={{ fontSize: 13 }}><input aria-label="IVA sobre la tarifa de Kushki" inputMode="decimal" value={ivaTxt} onChange={(e) => setIva(e.target.value)} style={campo} /> <b>%</b></span>
        </div>
        {!todoValido && <div style={{ fontSize: 12, color: '#C0392B', marginBottom: 10 }}>Cada porcentaje va entre 0 y 20, el fijo entre $0 y $100.000 y el IVA entre 0 y 30.</div>}
        <Btn variant="primary" style={{ width: '100%', justifyContent: 'center' }} disabled={!todoValido || (escrito === null && iva === null) || guardar.isPending} onClick={() => guardar.mutate()}>
          <Check size={14} /> {guardar.isPending ? 'Guardando…' : 'Guardar tarifas de Kushki'}
        </Btn>
      </div>
    </Panel>
  );
}
