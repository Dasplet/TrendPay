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
    </div>
  );
}
