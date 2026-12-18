'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// El "Modo caja" (anotar en TrendPay cada venta hecha en el datáfono) se retiró a pedido de los clientes. Quien entre a la
// dirección vieja (un acceso guardado) vuelve al inicio. Las anotaciones ya hechas siguen guardadas.
export default function CajaRetirada() {
  const router = useRouter();
  useEffect(() => { router.replace('/dashboard'); }, [router]);
  return null;
}
