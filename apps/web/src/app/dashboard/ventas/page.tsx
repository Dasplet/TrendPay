'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { datafonosApi } from '@/lib/api';
import { EmptyState, fmtCOP } from '@/components/user/UserTheme';
import { ClientePago, type ClienteWeb } from '@/components/ClientePago';
import { Opciones, Panel, PanelCabecera, fmtFecha } from '@/components/user/piezas';

interface Fila { cobros: number; bruto: number; comision: number; neto: number }
interface Terminal extends Fila { id: string; alias: string; canal?: CanalVenta }
interface Tienda extends Fila { empresa: string; sedeId: string | null; nombre: string; terminales: Terminal[] }
interface Resumen { total: Fila; porCanal?: { datafono: Fila; web: Fila; link?: Fila; qr?: Fila }; tiendas: Tienda[] }
interface Movimiento {
  id: string; estado: string; monto: number; neto?: number; terminal: string; tipo: 'cobro' | 'reembolso'; creado: string;
  ticketNumber: string | null; canal?: CanalVenta; cliente?: ClienteWeb | null;
}

type CanalVenta = 'datafono' | 'web' | 'link' | 'qr';

// De dónde vino la venta
const CANALES: Record<CanalVenta, string> = { datafono: 'Datáfono', web: 'Página web', link: 'Smartlink', qr: 'QR Bre-B' };
const Canal = ({ canal }: Readonly<{ canal?: CanalVenta }>) => <>{CANALES[canal ?? 'datafono']}</>;

const PERIODOS = [
  { clave: 'hoy', etiqueta: 'Hoy' },
  { clave: '7d', etiqueta: '7 días' },
  { clave: 'mes', etiqueta: 'Este mes' },
] as const;

// Verde lo que entra; un reembolso sale (neutro) y una venta ya reembolsada va tachada. El rojo queda para los rechazos.
function claseMonto(m: Movimiento) {
  if (m.tipo === 'reembolso') return undefined;
  return m.estado === 'reembolsado' ? 'tp-monto-anulado' : 'tp-success';
}

// Todo lo que entra por ventas: los cobros que se digitan en el datáfono, los pagos en línea de la página web y los QR Bre-B. TrendPay no cobra
// ni reembolsa desde aquí: cada venta y cada devolución llega desde Kushki y se refleja en el saldo y en los movimientos, en vivo.
// La cuenta principal ve todas sus tiendas; una tienda solo ve las suyas.
export default function MisVentasPage() {
  const [periodo, setPeriodo] = useState<(typeof PERIODOS)[number]['clave']>('hoy');

  const resumenQ = useQuery({
    queryKey: ['datafonos-resumen', false, periodo],
    queryFn: () => datafonosApi.resumen(periodo).then((r) => r.data as Resumen),
    refetchInterval: 30_000,
  });
  const movimientosQ = useQuery({
    queryKey: ['datafonos-cobros'],
    queryFn: () => datafonosApi.cobros().then((r) => r.data.cobros as Movimiento[]),
    refetchInterval: 30_000,
  });

  const resumen = resumenQ.data;
  const movimientos = (movimientosQ.data ?? []).filter((m) => m.estado === 'aprobado' || m.estado === 'reembolsado');
  const hayClientes = movimientos.some((m) => m.cliente); // solo los pagos en línea traen los datos de quien pagó
  const hayComision = (resumen?.total.comision ?? 0) > 0;
  const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

  return (
    <div className="tp-user-page">
      <div className="tp-barra">
        <Opciones nombre="Periodo" opciones={[...PERIODOS]} activa={periodo} onElegir={(c) => setPeriodo(c as typeof periodo)} />
      </div>

      {resumenQ.isError && <p className="tp-danger" style={{ fontSize: 14 }}>No se pudieron cargar las ventas</p>}

      <div className="tp-kpis">
        <div className="tp-kpi tp-kpi-grande">
          <span>Ventas del periodo</span>
          <strong>{fmtCOP(resumen?.total.bruto ?? 0)}</strong>
          <small>{plural(resumen?.total.cobros ?? 0, 'cobro aprobado', 'cobros aprobados')}</small>
        </div>
        {hayComision && (
          <div className="tp-kpi tp-kpi-grande">
            <span>Neto que recibes</span>
            <strong>{fmtCOP(resumen?.total.neto ?? 0)}</strong>
            <small>Después de {fmtCOP(resumen?.total.comision ?? 0)} de comisión</small>
          </div>
        )}
      </div>

      {/* Lo vendido por cada canal */}
      <dl className="tp-canales">
        <div>
          <dt>Datáfonos</dt>
          <dd>{fmtCOP(resumen?.porCanal?.datafono.bruto ?? 0)}</dd>
          <dd>{plural(resumen?.porCanal?.datafono.cobros ?? 0, 'cobro', 'cobros')}</dd>
        </div>
        <div>
          <dt>Página web</dt>
          <dd>{fmtCOP(resumen?.porCanal?.web.bruto ?? 0)}</dd>
          <dd>{plural(resumen?.porCanal?.web.cobros ?? 0, 'pago', 'pagos')}</dd>
        </div>
        <div>
          <dt>Smartlinks</dt>
          <dd>{fmtCOP(resumen?.porCanal?.link?.bruto ?? 0)}</dd>
          <dd>{plural(resumen?.porCanal?.link?.cobros ?? 0, 'pago', 'pagos')}</dd>
        </div>
        <div>
          <dt>QR Bre-B</dt>
          <dd>{fmtCOP(resumen?.porCanal?.qr?.bruto ?? 0)}</dd>
          <dd>{plural(resumen?.porCanal?.qr?.cobros ?? 0, 'pago', 'pagos')}</dd>
        </div>
      </dl>

      <Panel>
        <PanelCabecera title="Por tienda y punto de venta" />
          {!resumen || resumen.tiendas.length === 0 ? (
            <EmptyState title="Todavía no hay cobros aprobados en este periodo" />
          ) : (
            <>
            <div className="tp-desktop-table tp-tabla-ancha">
              <table className="tp-tabla">
                <thead>
                  <tr><th>Tienda / punto de venta</th><th>Origen</th><th className="tp-num">Cobros</th><th className="tp-num">Ventas</th><th className="tp-num">Comisión</th><th className="tp-num">Neto</th></tr>
                </thead>
                <tbody>
                  {resumen.tiendas.flatMap((t) => [
                    <tr key={`t-${t.sedeId ?? 'sin'}-${t.empresa}`} className="tp-fila-total">
                      <td colSpan={2}>{t.nombre}</td>
                      <td className="tp-num">{t.cobros}</td>
                      <td className="tp-num">{fmtCOP(t.bruto)}</td>
                      <td className="tp-num">{t.comision > 0 ? fmtCOP(t.comision) : '—'}</td>
                      <td className="tp-num">{fmtCOP(t.neto)}</td>
                    </tr>,
                    ...t.terminales.map((d) => (
                      <tr key={`d-${d.id}`} className="tp-fila-detalle">
                        <td>{d.alias}</td>
                        <td><Canal canal={d.canal} /></td>
                        <td className="tp-num">{d.cobros}</td>
                        <td className="tp-num">{fmtCOP(d.bruto)}</td>
                        <td className="tp-num">{d.comision > 0 ? fmtCOP(d.comision) : '—'}</td>
                        <td className="tp-num">{fmtCOP(d.neto)}</td>
                      </tr>
                    )),
                  ])}
                </tbody>
              </table>
            </div>
            <div className="tp-mobile-cards">
              {resumen.tiendas.map((t) => (
                <div key={`m-${t.sedeId ?? 'sin'}-${t.empresa}`} className="tp-vta-tienda">
                  <div className="tp-vta-tienda-head">
                    <strong>{t.nombre}</strong>
                    <span>{fmtCOP(t.bruto)}</span>
                  </div>
                  <small>{plural(t.cobros, 'cobro', 'cobros')}{t.comision > 0 ? ` · comisión ${fmtCOP(t.comision)} · neto ${fmtCOP(t.neto)}` : ''}</small>
                  {t.terminales.map((d) => (
                    <div key={`md-${d.id}`} className="tp-vta-punto">
                      <div className="tp-vta-punto-top">
                        <span>{d.alias}</span>
                        <strong>{fmtCOP(d.bruto)}</strong>
                      </div>
                      <div className="tp-vta-punto-bottom">
                        <small><Canal canal={d.canal} /></small>
                        <small>{plural(d.cobros, 'cobro', 'cobros')}{d.comision > 0 ? ` · neto ${fmtCOP(d.neto)}` : ''}</small>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            </>
          )}
      </Panel>

      <Panel>
        <PanelCabecera title="Últimos movimientos" sub="Ventas y reembolsos más recientes" />
          {movimientosQ.isLoading ? (
            <p className="tp-empty">Cargando…</p>
          ) : movimientos.length === 0 ? (
            <EmptyState title="Todavía no hay ventas" />
          ) : (
            <>
            <div className="tp-desktop-table tp-tabla-ancha">
              <table className="tp-tabla">
                <thead>
                  <tr><th>Fecha</th><th>Punto de venta</th><th>Origen</th><th>Tipo</th>{hayClientes && <th>Cliente</th>}<th>Ticket</th><th className="tp-num">Monto</th></tr>
                </thead>
                <tbody>
                  {movimientos.map((m) => {
                    const reembolso = m.tipo === 'reembolso';
                    const anulada = m.estado === 'reembolsado';
                    return (
                      <tr key={m.id}>
                        <td className="tp-fecha">{fmtFecha(m.creado)}</td>
                        <td>{m.terminal}</td>
                        <td><Canal canal={m.canal} /></td>
                        <td>{reembolso ? 'Reembolso' : anulada ? 'Venta reembolsada' : 'Venta'}</td>
                        {hayClientes && <td><ClientePago cliente={m.cliente} /></td>}
                        <td className="tp-ref">{m.ticketNumber ?? '—'}</td>
                        <td className="tp-num"><span className={claseMonto(m)}>{reembolso ? '−' : '+'}{fmtCOP(m.monto)}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="tp-mobile-cards">
              {movimientos.map((m) => {
                const reembolso = m.tipo === 'reembolso';
                const anulada = m.estado === 'reembolsado';
                return (
                  <div key={`mm-${m.id}`} className="tp-hist-card">
                    <div className="tp-hist-card-top">
                      <span className="tp-hist-card-desc">{m.terminal}</span>
                      <strong className={claseMonto(m)}>
                        {reembolso ? '−' : '+'}{fmtCOP(m.monto)}
                      </strong>
                    </div>
                    <div className="tp-hist-card-bottom">
                      <span>{fmtFecha(m.creado)}</span>
                      <span><Canal canal={m.canal} /></span>
                    </div>
                    <div className="tp-hist-card-bottom">
                      <span>{reembolso ? 'Reembolso' : anulada ? 'Venta reembolsada' : 'Venta'}</span>
                      {m.ticketNumber && <span className="tp-ref">Ticket {m.ticketNumber}</span>}
                    </div>
                    {m.cliente && <ClientePago cliente={m.cliente} />}
                  </div>
                );
              })}
            </div>
            </>
          )}
      </Panel>
    </div>
  );
}
