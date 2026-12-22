'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Panel, PanelHeader, Btn, fmt } from '@/components/admin/ui';

interface Estado {
  habilitada: boolean;
  frase: string;
  filas: { nombre: string; cantidad: number }[];
  vinculaciones: number;
  walletsConSaldo: number;
  saldoTotal: number;
}

// Borra el historial financiero y deja todas las billeteras en $0. Irreversible: pide una frase y solo funciona si el
// servidor tiene PERMITIR_LIMPIEZA=1.
export function LimpiezaDatos() {
  const queryClient = useQueryClient();
  const [frase, setFrase] = useState('');
  const [incluirVinculaciones, setIncluirVinculaciones] = useState(false);
  const { data } = useQuery({ queryKey: ['admin-limpieza'], queryFn: () => adminApi.limpiezaEstado().then((r) => r.data as Estado) });

  const limpiar = useMutation({
    mutationFn: () => adminApi.limpiarDatos(frase, incluirVinculaciones),
    onSuccess: ({ data: r }) => {
      toast.success(r.mensaje);
      setFrase('');
      setIncluirVinculaciones(false);
      queryClient.invalidateQueries(); // todo el panel se vuelve a leer
    },
    onError: (err: any) => toast.error(err.response?.data?.mensaje || 'No se pudo limpiar'),
  });

  const total = data?.filas.reduce((n, f) => n + f.cantidad, 0) ?? 0;
  const lista = (data?.filas ?? []).filter((f) => f.cantidad > 0);

  return (
    <Panel style={{ borderColor: 'var(--tp-danger)' }}>
      <PanelHeader title="Limpiar datos de prueba" />
      <div className="adm-cuerpo">
        <p className="adm-nota">
          Borra <strong>todo el historial</strong> (movimientos, retiros, consignaciones, cobros de datáfono, avisos, notificaciones y auditoría) y deja <strong>todas las billeteras en $0</strong>.
          Se conservan las cuentas, los bancos, el Branch de Kushki, los datáfonos, las comisiones y los QR personales. Las <strong>vinculaciones</strong> (documentos y contratos de clientes) solo se borran si marcas la casilla de abajo. <span className="tp-danger">No se puede deshacer.</span>
        </p>

        {data && (
          <div className="adm-caja" style={{ marginBottom: 16 }}>
            {total === 0 && data.saldoTotal === 0 && data.vinculaciones === 0
              ? 'No hay nada que limpiar: no hay historial, ni vinculaciones, y todas las billeteras están en $0.'
              : (
                <>
                  <strong>Se borraría ahora:</strong>
                  {lista.map((f) => <div key={f.nombre}>{f.cantidad} · {f.nombre}</div>)}
                  {data.vinculaciones > 0 && (
                    <label className="adm-casilla" style={{ margin: '12px 0' }}>
                      <input type="checkbox" checked={incluirVinculaciones} onChange={(e) => setIncluirVinculaciones(e.target.checked)} />
                      <span>También borrar las <strong>{data.vinculaciones} {data.vinculaciones === 1 ? 'vinculación' : 'vinculaciones'}</strong> con sus documentos y contratos. <span className="adm-espera">Márcala solo si son de prueba: pueden ser documentos reales de un cliente.</span></span>
                    </label>
                  )}
                  <div className="adm-espera">
                    {data.walletsConSaldo} billetera{data.walletsConSaldo === 1 ? '' : 's'} con saldo quedarían en $0: {fmt(data.saldoTotal)} desaparecen.
                  </div>
                </>
              )}
          </div>
        )}

        {data && !data.habilitada && (
          <p className="adm-nota">
            <strong>Desactivada en el servidor.</strong> Para usarla, agrega en Railway (servicio del API → Variables) la variable <code>PERMITIR_LIMPIEZA</code> con el valor <code>1</code>, espera el redespliegue y vuelve aquí. Cuando termines, quítala.
          </p>
        )}

        {data?.habilitada && (
          <div className="adm-filas-botones">
            <input
              value={frase}
              onChange={(e) => setFrase(e.target.value)}
              placeholder={`Escribe ${data.frase} para confirmar`}
              aria-label="Frase de confirmación"
              style={{ flex: '1 1 260px', width: 'auto' }}
            />
            <Btn variant="danger" disabled={frase !== data.frase || limpiar.isPending} onClick={() => limpiar.mutate()} style={{ minHeight: 40 }}>
              {limpiar.isPending ? 'Limpiando…' : 'Borrar todo y poner saldos en $0'}
            </Btn>
          </div>
        )}
      </div>
    </Panel>
  );
}
