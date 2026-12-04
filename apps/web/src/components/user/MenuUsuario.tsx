'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogOut, UserRound } from 'lucide-react';
import { UserAvatar } from '@/components/user/UserTheme';
import type { User } from '@/store/authStore';

// Botón con la foto del usuario en la barra superior: abre un menú pequeño para ir al perfil o cerrar sesión.
export function MenuUsuario({ user, cuenta, onLogout }: Readonly<{ user: User; cuenta: string; onLogout: () => void }>) {
  const [abierto, setAbierto] = useState(false);
  const caja = useRef<HTMLDivElement | null>(null);
  const pathname = usePathname();

  // Se cierra al cambiar de pantalla, al tocar fuera o con Escape
  useEffect(() => { setAbierto(false); }, [pathname]);
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: Event) => { if (caja.current && !caja.current.contains(e.target as Node)) setAbierto(false); };
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') setAbierto(false); };
    document.addEventListener('pointerdown', fuera);
    document.addEventListener('keydown', tecla);
    return () => { document.removeEventListener('pointerdown', fuera); document.removeEventListener('keydown', tecla); };
  }, [abierto]);

  return (
    <div className="tp-usermenu" ref={caja}>
      <button type="button" className="tp-usermenu-trigger" onClick={() => setAbierto((v) => !v)} aria-label="Menú de tu cuenta" aria-haspopup="menu" aria-expanded={abierto}>
        <UserAvatar user={user} size="sm" />
      </button>
      {abierto && (
        <div className="tp-usermenu-panel" role="menu">
          <div className="tp-usermenu-head">
            <strong>{user.nombre?.split(' ').slice(0, 3).join(' ')}</strong>
            <span>{cuenta}</span>
          </div>
          <Link href="/dashboard/perfil" role="menuitem" className="tp-usermenu-item"><UserRound size={16} /> Mi perfil</Link>
          <button type="button" role="menuitem" className="tp-usermenu-item tp-usermenu-out" onClick={onLogout}><LogOut size={16} /> Cerrar sesión</button>
        </div>
      )}
    </div>
  );
}
