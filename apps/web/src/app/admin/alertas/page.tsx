'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { Panel, PanelHeader, Etiqueta, fmt, type Tono } from '@/components/admin/ui';

type Nivel = 'alto' | 'medio' | 'info';
interface Alerta { id: string; nivel: Nivel; titulo: string; detalle: string; fecha: string; href?: string }
interface Respuesta { alertas: Alerta[]; reglas: { umbralRetiro: number; intentosPin: number; bloqueoMinutos: number } }

const NIVEL: Record<Nivel, { etiqueta: string; tono: Tono }> = {
  alto: { etiqueta: 'Alto', tono: 'mal' },
  medio: { etiqueta: 'Medio', tono: 'espera' },
  info: { etiqueta: 'Informativa', tono: 'neutro' },
};

function haceCuanto(fecha: string) {
  const diff = Date.now() - new Date(fecha).getTime();
  if (diff < 60_000) return 'Hace unos segundos';
  if (diff < 3_600_000) return `Hace ${Math.floor(diff / 60_000)} min`;
  if (diff < 86_400_000) return `Hace ${Math.floor(diff / 3_600_000)} h`;
  return new Date(fecha).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
}

// Alertas calculadas con los datos de ahora: si no hay nada que atender, no se muestra nada inventado
export default function AlertasPage() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin-alertas'],
    queryFn: () => api.get('/admin/alertas').then((r) => r.data as Respuesta),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const alertas = data?.alertas ?? [];

  return (
    <div className="adm-grid-2-1 adm-parejo">
      <Panel>
        <PanelHeader title={alertas.length ? `Alertas de riesgo activas (${alertas.length})` : 'Alertas de riesgo'} />
        {isLoading && <div className="adm-vacio">Cargando…</div>}
        {isError && <div className="adm-vacio tp-danger">No se pudieron cargar las alertas</div>}
        {data && alertas.length === 0 && (
          <div className="adm-vacio">
            <ShieldCheck size={24} style={{ margin: '0 auto 8px' }} />
            <strong>Todo al día</strong>
            <p>No hay retiros por revisar, cuentas bloqueadas, pagos sin confirmar ni saldos negativos.</p>
          </div>
        )}
        <div className="adm-filas adm-filas-apila">
          {alertas.map((a) => (
            <div key={a.id}>
              <div>
                <strong>{a.titulo}</strong>
                <small>{a.detalle}</small>
                <small>{haceCuanto(a.fecha)}</small>
              </div>
              <Etiqueta tono={NIVEL[a.nivel].tono}>{NIVEL[a.nivel].etiqueta}</Etiqueta>
              {a.href && <Link href={a.href} className="adm-btn">Revisar</Link>}
            </div>
          ))}
        </div>
      </Panel>

      {data && (
        <Panel>
          <PanelHeader title="Reglas vigentes" />
          <div className="adm-filas">
            {[
              { label: 'Retiro de monto alto', sub: 'Se avisa cuando un retiro pendiente llega a este monto', value: fmt(data.reglas.umbralRetiro) },
              { label: 'Bloqueo por PIN incorrecto', sub: 'La cuenta se bloquea temporalmente al fallar el PIN', value: `${data.reglas.intentosPin} intentos · ${data.reglas.bloqueoMinutos} min` },
              { label: 'Retiros sin resolver', sub: 'Se avisa a las 24 h (medio) y a las 48 h (alto)', value: '24 h / 48 h' },
              { label: 'Pagos Kushki sin confirmar', sub: 'Se avisa cuando una consignación sigue pendiente', value: '30 min' },
            ].map((r) => (
              <div key={r.label}>
                <div><strong>{r.label}</strong><small>{r.sub}</small></div>
                <span className="adm-valor">{r.value}</span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
