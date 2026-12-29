import { prisma } from '../index';
import { encrypt, decrypt } from './security';

// ══════════════════════════════════════
// QUIÉN PAGÓ EN LÍNEA
// ══════════════════════════════════════
// Kushki entrega, con cada pago en línea, los datos que el comprador escribió al pagar. Se guardan cifrados junto a la venta para que la
// tienda pueda reconocer el pedido. De la tarjeta no se guarda nada.

export interface ClienteWeb {
  nombre?: string; documento?: string; correo?: string; telefono?: string;
  banco?: string;
  cus?: string;        // PSE: el código que ve el comprador en su comprobante
  aprobacion?: string; // tarjeta: número de aprobación del banco
}

const texto = (...valores: unknown[]): string | undefined => {
  for (const v of valores) {
    const t = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
    if (t && t.length <= 160 && !/^(null|undefined|x+)$/i.test(t)) return t;
  }
  return undefined;
};

function objeto(v: unknown): Record<string, any> {
  if (v && typeof v === 'object') return v as Record<string, any>;
  if (typeof v === 'string' && v.startsWith('{')) { try { return JSON.parse(v) ?? {}; } catch { /* metadata que no es JSON */ } }
  return {};
}

// Acepta los nombres en snake_case (reporte .csv) o camelCase (consulta de Kushki)
export function clienteDePago(it: any): ClienteWeb | null {
  const meta = objeto(it?.metadata);
  const contacto = { ...objeto(it?.contact_details), ...objeto(it?.contactDetails) };
  const partido = [texto(contacto.first_name, contacto.firstName), texto(contacto.last_name, contacto.lastName)].filter(Boolean).join(' ');
  const metodo = String(it?.payment_method ?? it?.paymentMethod ?? '').toLowerCase();
  const submetodo = String(it?.payment_submethod_type ?? it?.paymentSubmethodType ?? it?.payment_submethod ?? '').toUpperCase();
  const pse = metodo.includes('transfer') || submetodo.includes('TRANSFER');
  const codigo = texto(it?.approval_code, it?.approvalCode);
  const c: ClienteWeb = {
    nombre: texto(it?.client_name, it?.clientName, it?.card_holder_name, it?.cardHolderName, partido, meta.name),
    documento: texto(it?.document_number, it?.documentNumber, it?.identification, contacto.document_number, contacto.documentNumber),
    correo: texto(it?.email, contacto.email, meta.email),
    telefono: texto(it?.phone_number, it?.phoneNumber, contacto.phone_number, contacto.phoneNumber),
    banco: texto(it?.bank_name, it?.bankName, it?.issuing_bank, it?.issuingBank),
    ...(pse ? { cus: texto(it?.cus, codigo) } : { aprobacion: codigo }),
  };
  const lleno = Object.fromEntries(Object.entries(c).filter(([, v]) => v)) as ClienteWeb;
  // Un código o un banco sin nadie detrás no identifica a un cliente, salvo el CUS
  return lleno.nombre || lleno.documento || lleno.correo || lleno.telefono || lleno.cus ? lleno : null;
}

export const cifrarCliente = (c: ClienteWeb | null | undefined): string | null => (c ? encrypt(JSON.stringify(c)) : null);

export function leerCliente(cif: string | null | undefined): ClienteWeb | null {
  if (!cif) return null;
  try { return JSON.parse(decrypt(cif)); } catch { return null; }
}

// Una venta que ya estaba registrada sin los datos del cliente los recibe la próxima vez que Kushki la devuelve
export async function completarCliente(aviso: Record<string, any>, clave: string | null): Promise<void> {
  const cif = cifrarCliente(aviso.cliente);
  if (!cif) return;
  const ticket = typeof aviso.ticket_number === 'string' && aviso.ticket_number ? aviso.ticket_number : null;
  const O = [...(clave ? [{ clientTransactionId: `terminal:${clave}` }] : []), ...(ticket ? [{ ticketNumber: ticket }] : [])];
  if (O.length) await prisma.cobroDatafono.updateMany({ where: { OR: O, clienteCif: null, terminal: { modelo: 'WEB' } }, data: { clienteCif: cif } });
}
