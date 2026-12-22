'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { datafonosApi } from '@/lib/api';
import { Filtros, Franja, Table, Td, Tr, fmt } from '@/components/admin/ui';

interface Fila { cobros: number; bruto: number; comision: number; neto: number }
interface Terminal extends Fila { id: string; alias: string; canal?: 'datafono' | 'web' }
interface Tienda extends Fila { empresa: string; sedeId: string | null; nombre: string; terminales: Terminal[] }
interface Resumen { total: Fila; porCanal?: { datafono: Fila; web: Fila }; tiendas: Tienda[] }

const PERIODOS = [
  { clave: 'hoy', etiqueta: 'Hoy' },
  { clave: '7d', etiqueta: '7 días' },
  { clave: 'mes', etiqueta: 'Este mes' },
] as const;

// Ventas aprobadas por tienda y por datáfono. Sirve igual para el cliente (sus tiendas) y para el administrador (todas
// las empresas): solo cambia de dónde se piden los datos.
export function ResumenVentas({ admin = false }: Readonly<{ admin?: boolean }>) {
  const [periodo, setPeriodo] = useState<(typeof PERIODOS)[number]['clave']>('hoy');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['datafonos-resumen', admin, periodo],
    queryFn: () => (admin ? datafonosApi.admin.resumen(periodo) : datafonosApi.resumen(periodo)).then((r) => r.data as Resumen),
    refetchInterval: 30_000,
  });
  const hayComision = (data?.total.comision ?? 0) > 0;

  const cobros = (n: number) => `${n} cobro${n === 1 ? '' : 's'}`;

  return (
    <>
      <div className="adm-filtros">
        <Filtros nombre="Periodo" opciones={PERIODOS} activa={periodo} onElegir={(c) => setPeriodo(c as typeof periodo)} />
      </div>

      {isLoading && <p className="adm-vacio">Cargando ventas…</p>}
      {isError && <p className="adm-vacio tp-danger">No se pudieron cargar las ventas</p>}

      {data && (
        <>
          <Franja dentro items={[
            { label: 'Total aprobado', value: fmt(data.total.bruto), nota: `${cobros(data.total.cobros)}${hayComision ? ` · comisión ${fmt(data.total.comision)} · neto ${fmt(data.total.neto)}` : ''}` },
            // De dónde vienen las ventas: los datáfonos y los pagos en línea de la página web
            ...(data.porCanal && (data.porCanal.datafono.cobros > 0 || data.porCanal.web.cobros > 0) ? [
              { label: 'Datáfonos', value: fmt(data.porCanal.datafono.bruto), nota: cobros(data.porCanal.datafono.cobros) },
              { label: 'Página web', value: fmt(data.porCanal.web.bruto), nota: cobros(data.porCanal.web.cobros) },
            ] : []),
          ]} />

          {data.tiendas.length === 0 ? <p className="adm-vacio">Todavía no hay cobros aprobados en este período</p> : (
            <Table headers={['Tienda / datáfono', 'Cobros', 'Vendido', 'Comisión', 'Neto']} numericas={['Cobros', 'Vendido', 'Comisión', 'Neto']}>
              {data.tiendas.flatMap((t) => [
                <Tr key={`${t.empresa}:${t.sedeId ?? ''}`}>
                  <Td><strong>{t.nombre}</strong>{admin && <small>{t.empresa}</small>}</Td>
                  <Td>{t.cobros}</Td><Td className="adm-monto">{fmt(t.bruto)}</Td><Td>{fmt(t.comision)}</Td><Td>{fmt(t.neto)}</Td>
                </Tr>,
                ...t.terminales.map((d) => (
                  <Tr key={`${t.empresa}:${t.sedeId ?? ''}:${d.id}`} className="adm-fila-hija">
                    <Td className="adm-gris">{d.alias}</Td>
                    <Td className="adm-gris">{d.cobros}</Td><Td>{fmt(d.bruto)}</Td><Td className="adm-gris">{fmt(d.comision)}</Td><Td className="adm-gris">{fmt(d.neto)}</Td>
                  </Tr>
                )),
              ])}
            </Table>
          )}
        </>
      )}
    </>
  );
}
