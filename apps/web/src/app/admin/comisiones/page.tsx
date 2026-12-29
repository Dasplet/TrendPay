'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Cifra, Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';
import { useState } from 'react';
import toast from 'react-hot-toast';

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
      void queryClient.invalidateQueries({ queryKey:['admin-comision'] });
      void queryClient.invalidateQueries({ queryKey:['admin-metrics'] });
    },
    onError: (e:any) => toast.error(e.response?.data?.mensaje || 'No se pudo guardar la comisión'),
  });

  // Calculado en el servidor sobre TODAS las operaciones exitosas: la suma cuadra con el total de arriba
  const orden = ['datafono', 'qr', 'web', 'consigna', 'envio', 'cobro', 'retiro', 'otros'];
  const bycat: Record<string,number> = Object.fromEntries(
    Object.entries((m.comisiones_por_tipo || {}) as Record<string, number>)
      .filter(([, v]) => Math.round(v) !== 0)
      .sort(([a], [b]) => orden.indexOf(a) - orden.indexOf(b)),
  );

  const catLabels: Record<string,string> = { datafono:'Datáfonos', qr:'Cobros por QR Bre-B', web:'Página web y Smartlinks', consigna:'Recargas con tarjeta y PSE', envio:'Envíos', cobro:'Cobros', retiro:'Retiros', otros:'Otros' };

  return (
    <div className="adm-pila">
      <div className="adm-cifras">
        <Cifra label="Total de comisiones cobradas" value={fmt(m.total_comisiones||0)} />
        <Cifra label="Tarifa actual (% + parte fija)" value={`${vigente.pct}% + ${fmt(vigente.fija)}`} />
        <Cifra label="Volumen base para la comisión" value={fmt(m.total_volumen||0)} />
      </div>

      <div className="adm-grid-1-1 adm-parejo">
        <div className="adm-pila">
        <Panel>
          <PanelHeader title="Comisión por categoría" />
          <div className="adm-filas">
            {Object.entries(bycat).map(([cat, val]) => (
              <div key={cat}>
                <div>{catLabels[cat]||cat}</div>
                <span className="adm-valor">{fmt(val)}</span>
              </div>
            ))}
          </div>
          {Object.keys(bycat).length === 0 && <div className="adm-vacio">Sin datos de comisiones</div>}
        </Panel>

        <Panel>
          <PanelHeader title="Configurar comisión" />
          <div className="adm-texto">
            Es un porcentaje del monto más una <strong>parte fija en pesos</strong>, igual para todos los medios de pago. En recargas con tarjeta y PSE se cobra encima del monto; en los cobros por QR Bre-B y con datáfono se descuenta de lo cobrado. Los retiros no llevan comisión. El porcentaje de los datáfonos se configura en Datáfonos.
          </div>
          <div className="adm-filas">
            <div>
              <div>Tarjeta, PSE y envíos</div>
              <span className="adm-tarifa"><input type="number" aria-label="Porcentaje de tarjeta, PSE y envíos" className="adm-cifra" value={escrito.pct} onChange={e => setEditado(v => ({ ...v, pct:e.target.value }))} min={0} max={20} step={0.1} /> %</span>
            </div>
            <div>
              <div>Cobros por QR Bre-B</div>
              <span className="adm-tarifa"><input type="number" aria-label="Porcentaje de cobros por QR Bre-B" className="adm-cifra" value={escrito.breb} onChange={e => setEditado(v => ({ ...v, breb:e.target.value }))} min={0} max={20} step={0.1} /> %</span>
            </div>
            <div>
              <div>Parte fija (todos los medios)</div>
              <span className="adm-tarifa">$ <input type="number" aria-label="Parte fija en pesos" className="adm-cifra" value={escrito.fija} onChange={e => setEditado(v => ({ ...v, fija:e.target.value }))} min={0} max={100000} step={50} /></span>
            </div>
          </div>
          <div className="adm-cuerpo">
            {!todoValido && <p className="adm-error">Los porcentajes van entre 0 y 20, y la parte fija entre $0 y $100.000.</p>}
            <Btn variant="primary" style={{ width:'100%' }} disabled={!todoValido || !hayCambios || guardar.isPending} onClick={() => guardar.mutate()}>
              {guardar.isPending ? 'Guardando…' : 'Guardar comisión'}
            </Btn>
            <p className="adm-suave" style={{ marginTop: 12 }}>Aplica a las operaciones nuevas; las ya hechas conservan la comisión con la que se cobraron.</p>
          </div>
        </Panel>
        </div>

        <TarifasKushki />
      </div>
    </div>
  );
}

// ── Tarifas de Kushki: lo que Kushki le cobra a TrendPay por operación (% + fijo). Con ellas el dashboard calcula la rentabilidad. ──
const CANALES: { clave: 'datafono' | 'breb' | 'tarjeta' | 'pse' | 'payout' | 'rechazada' | 'devolucion'; label: string; ayuda: string }[] = [
  { clave: 'datafono', label: 'Datáfono (tarjeta presente)', ayuda: 'Tarjetas nacionales. Amex y Diners: 2,7% + $450; internacionales: 3,9% + $1.800' },
  { clave: 'breb', label: 'Transfer In · Bre-B', ayuda: 'Cobros por QR Bre-B' },
  { clave: 'tarjeta', label: 'Tarjeta en línea', ayuda: 'Página web, Smartlinks y recargas, con tarjetas nacionales' },
  { clave: 'pse', label: 'Transfer In · PSE', ayuda: 'Recargas por PSE' },
  { clave: 'payout', label: 'PayOut (retiros)', ayuda: 'Cada retiro enviado por Kushki' },
  { clave: 'rechazada', label: 'Tarjeta rechazada', ayuda: 'Por cada venta con tarjeta rechazada' },
  { clave: 'devolucion', label: 'Devolución', ayuda: 'Por cada reembolso' },
];

function TarifasKushki() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin-tarifas-kushki'], queryFn: () => adminApi.tarifasKushki(), select: (d) => d.data.tarifas });
  const [escrito, setEscrito] = useState<Record<string, { pct: string; fija: string }> | null>(null);
  const [iva, setIva] = useState<string | null>(null);
  const [ivaRetiros, setIvaRetiros] = useState<string | null>(null);
  const desdeServidor = (): Record<string, { pct: string; fija: string }> => Object.fromEntries(CANALES.map((c) => [c.clave, data?.[c.clave] ? { pct: String(data[c.clave].pct), fija: String(data[c.clave].fija) } : { pct: '', fija: '' }]));
  const valores = escrito ?? desdeServidor();
  const ivaTxt = iva ?? String(data?.ivaPct ?? 0);
  const ivaRetirosTxt = ivaRetiros ?? String(data?.ivaPayoutPct ?? 19);
  const num = (v: string) => Number.parseFloat(v.replace(',', '.'));
  // Una fila vacía = sin tarifa (su costo no se calcula). Si se escribe algo, deben estar los dos números.
  const filaValida = (f: { pct: string; fija: string }) => (f.pct.trim() === '' && f.fija.trim() === '') || (num(f.pct) >= 0 && num(f.pct) <= 20 && num(f.fija || '0') >= 0 && num(f.fija || '0') <= 100000 && f.pct.trim() !== '');
  const todoValido = CANALES.every((c) => filaValida(valores[c.clave])) && [ivaTxt, ivaRetirosTxt].every((v) => num(v) >= 0 && num(v) <= 30);
  const guardar = useMutation({
    mutationFn: () => adminApi.guardarTarifasKushki({
      ...Object.fromEntries(CANALES.map((c) => { const f = valores[c.clave]; return [c.clave, f.pct.trim() === '' ? null : { pct: num(f.pct), fija: Math.round(num(f.fija || '0')) }]; })),
      ivaPct: num(ivaTxt),
      ivaPayoutPct: num(ivaRetirosTxt),
    }),
    onSuccess: () => {
      toast.success('Tarifas de Kushki guardadas');
      setEscrito(null); setIva(null); setIvaRetiros(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-tarifas-kushki'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-rentabilidad'] });
    },
    onError: (e: any) => toast.error(e.response?.data?.mensaje || 'No se pudieron guardar las tarifas'),
  });
  const cambiar = (clave: string, campoDe: 'pct' | 'fija', v: string) => setEscrito({ ...valores, [clave]: { ...valores[clave], [campoDe]: v } });
  return (
    <Panel>
      <PanelHeader title="Tarifas de Kushki" />
      <div className="adm-texto">
        Lo que <strong>Kushki le cobra a TrendPay</strong> por cada operación: un porcentaje del valor más un fijo en pesos. Con estas cifras el
        dashboard calcula la rentabilidad (comisión de TrendPay − lo que cobra Kushki). Deja la fila vacía si aún no conoces la tarifa.
      </div>
      <div className="adm-filas adm-filas-apila">
        {CANALES.map((c) => (
          <div key={c.clave}>
            <div><strong>{c.label}</strong><small>{c.ayuda}</small></div>
            <span className="adm-tarifa">
              <input aria-label={`${c.label}: porcentaje`} className="adm-cifra" inputMode="decimal" placeholder="—" value={valores[c.clave].pct} onChange={(e) => cambiar(c.clave, 'pct', e.target.value)} /> % + $
              <input aria-label={`${c.label}: valor fijo`} className="adm-cifra" inputMode="numeric" placeholder="—" value={valores[c.clave].fija} onChange={(e) => cambiar(c.clave, 'fija', e.target.value.replace(/\D/g, ''))} />
            </span>
          </div>
        ))}
        <div>
          <div><strong>IVA sobre la tarifa de las ventas</strong><small>0 si Kushki no lo cobra o ya está incluido</small></div>
          <span className="adm-tarifa"><input aria-label="IVA sobre la tarifa de las ventas" className="adm-cifra" inputMode="decimal" value={ivaTxt} onChange={(e) => setIva(e.target.value)} /> %</span>
        </div>
        <div>
          <div><strong>IVA sobre la tarifa de los retiros</strong><small>Se suma a la comisión, no al monto retirado</small></div>
          <span className="adm-tarifa"><input aria-label="IVA sobre la tarifa de los retiros" className="adm-cifra" inputMode="decimal" value={ivaRetirosTxt} onChange={(e) => setIvaRetiros(e.target.value)} /> %</span>
        </div>
      </div>
      <div className="adm-cuerpo">
        {!todoValido && <p className="adm-error">Cada porcentaje va entre 0 y 20, el fijo entre $0 y $100.000 y el IVA entre 0 y 30.</p>}
        <div className="adm-pie-botones">
          <Btn variant="primary" disabled={!todoValido || (escrito === null && iva === null && ivaRetiros === null) || guardar.isPending} onClick={() => guardar.mutate()}>
            {guardar.isPending ? 'Guardando…' : 'Guardar tarifas de Kushki'}
          </Btn>
        </div>
      </div>
    </Panel>
  );
}
