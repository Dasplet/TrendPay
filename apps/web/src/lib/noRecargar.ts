import { useEffect } from 'react';

// Pantallas que no se pueden recargar solas cuando se publica una versión nueva (p. ej. un QR que el cliente está escaneando:
// al recargar desaparecería). Mientras haya alguna activa, el aviso de versión nueva espera.
const activas = new Set<symbol>();

export function pantallaOcupada() {
  return activas.size > 0;
}

export function useNoRecargar(activo: boolean) {
  useEffect(() => {
    if (!activo) return;
    const marca = Symbol('no-recargar');
    activas.add(marca);
    return () => { activas.delete(marca); };
  }, [activo]);
}
