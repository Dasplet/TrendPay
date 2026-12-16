import { Request, Response, NextFunction } from 'express';

// Cuentas de demostración: su dinero es ficticio. Todo lo que en una cuenta real iría a Kushki o a un banco (cobros con QR,
// cobros y reembolsos en el datáfono, retiros) se simula aquí, y sus referencias empiezan por "DEMO-" para que nada del
// sistema las confunda con operaciones reales (las conciliaciones automáticas nunca le preguntan a Kushki por ellas).
export const PREFIJO_DEMO = 'DEMO-';

// Cuánto tarda en "llegar" el pago ficticio de un QR o de un datáfono de la demo
export const ESPERA_PAGO_DEMO_MS = 6_000;

export const esReferenciaDemo = (referencia?: string | null): boolean => !!referencia && referencia.startsWith(PREFIJO_DEMO);
export const esSerialDemo = esReferenciaDemo;

// Número de ticket ficticio (único) para un pago de la demo
export const ticketDemo = (): string => `DEMO${Date.now()}${Math.floor(Math.random() * 1e6).toString().padStart(6, '0')}`;

export const MENSAJE_NO_EN_DEMO = 'Esta función no está disponible en la cuenta demo';

// Middleware (después de conCuenta): la cuenta demo no puede usar lo que no se puede simular (tarjeta, PSE, llaves Bre-B…)
export function noEnDemo(req: Request, res: Response, next: NextFunction) {
  if (req.cuenta?.esDemo) return res.status(403).json({ ok: false, mensaje: MENSAJE_NO_EN_DEMO, code: 'CUENTA_DEMO' });
  next();
}
