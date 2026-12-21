'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft, LogOut, Menu } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { datafonosApi, walletApi } from '@/lib/api';
import { useTiempoReal, ETIQUETA_ESTADO } from '@/lib/tiempoReal';
import { useAuthStore } from '@/store/authStore';
import { BrandLogo, UserAvatar, userMenu } from '@/components/user/UserTheme';
import { permisoDeRuta, puede } from '@/lib/permisos';
import { CodigoOperacion } from '@/components/user/CodigoOperacion';
import { NotificacionesUsuario } from '@/components/user/NotificacionesUsuario';
import { ThemeToggle } from '@/components/ThemeToggle';
import { MenuUsuario } from '@/components/user/MenuUsuario';
import { AvisoDemo } from '@/components/user/AvisoDemo';

// Título y subtítulo de la barra superior según la pantalla (se toma la ruta más específica que coincida)
// Accesos fijos de la barra inferior en el celular; el resto de opciones van en "Más"
const ACCESOS_BARRA = ['/dashboard', '/dashboard/historial', '/dashboard/cobrar-qr', '/dashboard/ventas'];

const TITULOS: [string, { title: string; sub: string }][] = [
  ['/dashboard/seguridad/sesiones', { title: 'Sesiones activas', sub: 'Dónde está abierta tu cuenta' }],
  ['/dashboard/seguridad/biometria', { title: 'Biometría', sub: 'Entra sin escribir tu PIN' }],
  ['/dashboard/seguridad/cambiar-pin', { title: 'Cambiar PIN', sub: 'Tu clave de 4 dígitos' }],
  ['/dashboard/seguridad/verificacion-2fa', { title: 'Verificación en dos pasos', sub: 'Un código al correo para proteger tu cuenta' }],
  ['/dashboard/seguridad', { title: 'Seguridad', sub: 'PIN, verificación en dos pasos y sesiones' }],
  ['/dashboard/perfil/editar', { title: 'Editar perfil', sub: 'Tus datos de contacto' }],
  ['/dashboard/perfil', { title: 'Mi perfil', sub: 'Tus datos y tu cuenta' }],
  ['/dashboard/bancos/nuevo', { title: 'Vincular banco', sub: 'Nueva cuenta para tus retiros' }],
  ['/dashboard/bancos', { title: 'Mis bancos', sub: 'Cuentas para tus retiros' }],
  ['/dashboard/retiros', { title: 'Mis retiros', sub: 'Retiros a bancos de tu empresa' }],
  ['/dashboard/comisiones', { title: 'Comisiones del mes', sub: 'Lo que TrendPay te cobró, para tu factura' }],
  ['/dashboard/rechazos', { title: 'Rechazos', sub: 'Consignaciones rechazadas y posibles cobros dobles' }],
  ['/dashboard/retirar-banco', { title: 'Retirar a banco', sub: 'Envía tu saldo a una cuenta bancaria' }],
  ['/dashboard/cobrar-qr', { title: 'Cobrar', sub: 'Recibe pagos con tu QR' }],
  ['/dashboard/ventas', { title: 'Mis ventas', sub: 'Datáfonos, página web y QR, en vivo' }],
  ['/dashboard/historial', { title: 'Historial', sub: 'Movimientos de tu cuenta' }],
];

// «Diciembre de 2026», en hora de Colombia: las cifras del inicio son las del mes en curso
function mesActual() {
  const mes = new Date().toLocaleDateString('es-CO', { month: 'long', year: 'numeric', timeZone: 'America/Bogota' });
  return mes.charAt(0).toUpperCase() + mes.slice(1);
}

export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const router = useRouter();
  const pathname = usePathname();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [hydrated, setHydrated] = useState(false);
  const [masAbierto, setMasAbierto] = useState(false);
  // Tiempo real: saldo, historial y cobros se actualizan solos cada vez que cambia algo en la cuenta
  const enVivo = useTiempoReal(hydrated && !!user && user.rol !== 'admin');

  // El saldo que se muestra estaba guardado desde el inicio de sesión y no cambiaba con las ventas que iban entrando. Ahora se
  // consulta el saldo real: con cada aviso en vivo (que vuelve a pedir todas las consultas), al volver a la app y cada 30 s.
  const updateBalance = useAuthStore((s) => s.updateBalance);
  const saldoReal = useQuery({
    queryKey: ['wallet-balance', user?.id],
    queryFn: async () => (await walletApi.balance()).data as { saldo: number },
    enabled: hydrated && !!user && user.rol !== 'admin' && puede(user, 'verSaldo'),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const saldoNuevo = saldoReal.data?.saldo;
  useEffect(() => {
    if (typeof saldoNuevo === 'number' && Number.isFinite(saldoNuevo)) updateBalance(saldoNuevo);
  }, [saldoNuevo, updateBalance]);

  // Espera a que zustand rehidrate desde localStorage antes de decidir si redirige a /login.
  // Sin esto, una recarga completa (p. ej. abrir un enlace de pago QR compartido en una pestaña nueva)
  // manda al usuario ya autenticado a /login porque el store todavía está vacío en el primer render.
  // useAuthStore.persist no existe durante el render en el servidor — esto debe vivir por completo en useEffect.
  useEffect(() => {
    if (useAuthStore.persist.hasHydrated()) {
      setHydrated(true);
      return;
    }
    return useAuthStore.persist.onFinishHydration(() => setHydrated(true));
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!user) {
      router.push('/login');
      return;
    }
    if (user.rol === 'admin') router.push('/admin');
  }, [router, user, hydrated]);

  // El menú "Más" se cierra al cambiar de pantalla
  useEffect(() => { setMasAbierto(false); }, [pathname]);

  // El enlace de cobro con datáfono solo aparece si la cuenta tiene terminales asignados
  const { data: tieneDatafonos } = useQuery({
    queryKey: ['datafonos-terminales', user?.id],
    queryFn: () => datafonosApi.terminales(),
    select: (res) => (res.data.terminales as unknown[]).length > 0,
    enabled: hydrated && !!user && user.rol !== 'admin' && puede(user, 'recargar'),
    staleTime: 5 * 60_000,
  });

  // Una subcuenta que entra por URL a una operación que no tiene permitida
  // vuelve al inicio (el backend igual la rechazaría con 403).
  const permisoRequerido = permisoDeRuta(pathname);
  // El PIN, la verificación en dos pasos y las sesiones son de la cuenta principal: una tienda no entra a Seguridad
  const seguridadDeTienda = !!user?.cuentaPadre && pathname.startsWith('/dashboard/seguridad');
  const rutaBloqueada = (!!user && !!permisoRequerido && !puede(user, permisoRequerido)) || seguridadDeTienda;
  useEffect(() => {
    if (hydrated && rutaBloqueada) router.replace('/dashboard');
  }, [hydrated, rutaBloqueada, router]);

  if (!hydrated || !user || rutaBloqueada) return null;

  async function handleLogout() {
    await logout();
    router.push('/login');
  }

  const pagina = pathname === '/dashboard'
    ? { title: 'Inicio', sub: mesActual() }
    : (TITULOS.find(([ruta]) => pathname === ruta || pathname.startsWith(`${ruta}/`))?.[1] ?? { title: 'TrendPay', sub: '' });
  // Botón "atrás" (celular): sube un nivel — de una subpantalla de Seguridad a Seguridad; del resto, al inicio
  const rutaAtras = pathname.startsWith('/dashboard/') ? pathname.replace(/\/[^/]+\/?$/, '') : null;
  const destinoAtras = rutaAtras && rutaAtras !== '/dashboard' && TITULOS.some(([r]) => r === rutaAtras) ? rutaAtras : '/dashboard';
  const estado = ETIQUETA_ESTADO[enVivo];
  const cuenta = user.cuentaPadre ? `Tienda de ${user.cuentaPadre.nombre}` : 'Cuenta principal';

  const opciones = userMenu.flatMap((g) => g.items).filter((item) => (!item.permiso || puede(user, item.permiso)) && (!item.soloConDatafonos || tieneDatafonos) && (!item.soloPrincipal || !user.cuentaPadre) && (!item.soloTienda || !!user.cuentaPadre));
  const enBarra = opciones.filter((item) => ACCESOS_BARRA.includes(item.href));
  const enMas = opciones.filter((item) => !ACCESOS_BARRA.includes(item.href));
  const estaActiva = (href: string) => pathname === href || (href !== '/dashboard' && pathname.startsWith(href));

  return (
    <div className="tp-user-shell">
      <aside className="tp-sidebar">
        <div className="tp-sidebar-logo">
          <BrandLogo />
          <div><span className="tp-sidebar-badge">{cuenta}</span></div>
        </div>

        <nav className="tp-sidebar-nav">
          {userMenu.map((group) => (
            <div key={group.section} className="tp-nav-group">
              <p>{group.section}</p>
              {group.items.filter((item) => (!item.permiso || puede(user, item.permiso)) && (!item.soloConDatafonos || tieneDatafonos) && (!item.soloPrincipal || !user.cuentaPadre) && (!item.soloTienda || !!user.cuentaPadre)).map((item) => {
                const active = pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(item.href));
                return (
                  <Link key={item.href} href={item.href} className={`tp-nav-link ${active ? 'active' : ''}`}>
                    {item.icon}
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="tp-sidebar-footer">
          <div className="tp-sidebar-user">
            <UserAvatar user={user} size="sm" />
            <div>
              <strong>{user.nombre?.split(' ').slice(0, 2).join(' ')}</strong>
              <span>{user.cuentaPadre ? user.cuentaPadre.nombre : `CC ${user.cedula}`}</span>
            </div>
          </div>
          <button onClick={handleLogout} className="tp-logout-button">
            <LogOut size={16} />
            Cerrar sesión
          </button>
        </div>
      </aside>

      <div className="tp-main-area">
        <header className="tp-topbar">
          {pathname !== '/dashboard' && (
            <Link href={destinoAtras} className="tp-back-button" aria-label="Volver">
              <ChevronLeft size={22} />
            </Link>
          )}
          <div className="tp-topbar-title">
            <h1>{pagina.title}</h1>
            {pagina.sub && <p>{pagina.sub}</p>}
          </div>
          <div className="tp-topbar-actions">
            <span className="tp-live" title="La pantalla se actualiza sola cada vez que algo cambia">
              <i style={{ background: estado.color }} />
              {estado.texto}
            </span>
            <ThemeToggle className="tp-icon-button" iconSize={17} />
            <NotificacionesUsuario />
            <MenuUsuario user={user} cuenta={cuenta} onLogout={handleLogout} />
          </div>
        </header>

        {user.eliminacionProgramadaAt && (
          <div role="alert" style={{ margin: '14px 24px 0', padding: '12px 16px', borderRadius: 12, background: 'rgba(212,160,23,.15)', border: '1px solid rgba(212,160,23,.5)', fontSize: 13 }}>
            <strong>Tu cuenta se eliminará el {new Date(user.eliminacionProgramadaAt).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}.</strong>{' '}
            Hasta entonces solo puedes retirar tu saldo. Retíralo antes de esa fecha.
          </div>
        )}
        <AvisoDemo />
        {children}
      </div>
      <CodigoOperacion />

      {/* Celular: navegación como app (la barra lateral solo se ve en pantallas grandes) */}
      <nav className="tp-bottom-nav" aria-label="Navegación principal">
        {enBarra.map((item) => (
          <Link key={item.href} href={item.href} className={estaActiva(item.href) ? 'active' : ''}>
            {item.icon}
            <span>{item.href === '/dashboard/cobrar-qr' ? 'Cobrar' : item.label}</span>
          </Link>
        ))}
        <button type="button" onClick={() => setMasAbierto(true)} className={enMas.some((i) => estaActiva(i.href)) ? 'active' : ''} aria-haspopup="dialog">
          <Menu />
          <span>Más</span>
        </button>
      </nav>
      {masAbierto && (
        <>
          <div className="tp-more-backdrop" onClick={() => setMasAbierto(false)} aria-hidden="true" />
          <div className="tp-more-sheet" role="dialog" aria-label="Más opciones">
            <div className="tp-sheet-grip" />
            <div className="tp-sheet-user">
              <UserAvatar user={user} size="sm" />
              <div>
                <strong>{user.nombre?.split(' ').slice(0, 2).join(' ')}</strong>
                <span>{cuenta}</span>
              </div>
            </div>
            {enMas.map((item) => (
              <Link key={item.href} href={item.href} className={estaActiva(item.href) ? 'active' : ''}>
                {item.icon}
                {item.label}
              </Link>
            ))}
            <button type="button" className="tp-sheet-item tp-sheet-out" onClick={handleLogout}>
              <LogOut size={15} />
              Cerrar sesión
            </button>
          </div>
        </>
      )}
    </div>
  );
}
