// Quién pagó en línea: nombre arriba y debajo documento, contacto, banco y el código con que el cliente lo ve en su comprobante
export interface ClienteWeb {
  nombre?: string; documento?: string; correo?: string; telefono?: string; banco?: string; cus?: string; aprobacion?: string;
}

export function lineasCliente(c: ClienteWeb): string[] {
  return [
    c.documento && `Doc. ${c.documento}`, c.correo, c.telefono && `Tel. ${c.telefono}`, c.banco,
    c.cus && `CUS ${c.cus}`, c.aprobacion && `Aprobación ${c.aprobacion}`,
  ].filter((x): x is string => !!x);
}

export function ClientePago({ cliente }: Readonly<{ cliente?: ClienteWeb | null }>) {
  if (!cliente) return <>—</>;
  return (
    <div className="tp-cliente">
      {cliente.nombre && <span>{cliente.nombre}</span>}
      {lineasCliente(cliente).map((l) => <small key={l}>{l}</small>)}
    </div>
  );
}
