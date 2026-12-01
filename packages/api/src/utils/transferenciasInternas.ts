import { Request, Response, NextFunction } from 'express';

// Las transferencias entre cuentas de TrendPay (enviar y el QR de TrendPay) ya no se ofrecen: el dinero entra por datáfono, página web
// o QR Bre-B y sale por retiro. Las pantallas se quitaron; esto cierra también el servidor, para que nadie las use con un enlace viejo o
// con un token técnico. PERMITIR_TRANSFERENCIAS_INTERNAS=true las vuelve a abrir (las pruebas automáticas lo usan).
export function transferenciasInternas(_req: Request, res: Response, next: NextFunction) {
  if (process.env.PERMITIR_TRANSFERENCIAS_INTERNAS === 'true') return next();
  res.status(410).json({ ok: false, mensaje: 'Esta función ya no está disponible. El dinero se cobra por Bre-B, datáfono o la página web.' });
}
