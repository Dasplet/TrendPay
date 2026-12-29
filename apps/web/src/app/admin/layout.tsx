'use client';
import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';
import Link from 'next/link';
import {
  LayoutDashboard, Users, ArrowLeftRight,
  Landmark, Percent, AlertTriangle, FileText,
  Settings, ClipboardList, UserCheck, LogOut, Search, CreditCard, FolderCheck, Smartphone, Menu, X, PlayCircle, Receipt
} from 'lucide-react';
import { NotificationBell } from '@/components/admin/NotificationBell';
import { useTiempoReal, ETIQUETA_ESTADO } from '@/lib/tiempoReal';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Logo } from '@/components/Logo';

const NAV = [
  { section: 'General', items: [
    { href: '/admin',               icon: LayoutDashboard, label: 'Dashboard'          },
    { href: '/admin/usuarios',      icon: Users,           label: 'Usuarios'           },
    { href: '/admin/transacciones', icon: ArrowLeftRight,  label: 'Transacciones'      },
  ]},
  { section: 'Operaciones', items: [
    { href: '/admin/retiros',       icon: Landmark,        label: 'Retiros'            },
    { href: '/admin/comisiones',    icon: Percent,         label: 'Comisiones'         },
    { href: '/admin/facturacion',   icon: Receipt,         label: 'Facturación'        },
    { href: '/admin/pagos-kushki',  icon: CreditCard,      label: 'Pagos Kushki'       },
    { href: '/admin/datafonos',     icon: Smartphone,      label: 'Datáfonos'          },
    { href: '/admin/vinculaciones', icon: FolderCheck,     label: 'Vinculaciones'      },
    { href: '/admin/demo',          icon: PlayCircle,      label: 'Cuenta demo'        },
  ]},
  { section: 'Seguridad', items: [
    { href: '/admin/alertas',       icon: AlertTriangle,   label: 'Alertas'            },
    { href: '/admin/reportes',      icon: FileText,        label: 'Reportes'           },
  ]},
  { section: 'Sistema', items: [
    { href: '/admin/configuracion',      icon: Settings,      label: 'Configuración'      },
    { href: '/admin/auditoria-admin',    icon: ClipboardList, label: 'Auditoría admin'    },
    { href: '/admin/auditoria-usuarios', icon: UserCheck,     label: 'Auditoría usuarios' },
  ]},
];

const PAGE_TITLES: Record<string, { title: string; sub: string }> = {
  '/admin':                    { title: 'Dashboard',           sub: 'Resumen general de la plataforma'        },
  '/admin/usuarios':           { title: 'Usuarios',            sub: 'Empresas, sedes y su conexión con Kushki'         },
  '/admin/transacciones':      { title: 'Transacciones',       sub: 'Historial global de movimientos'         },
  '/admin/retiros':            { title: 'Retiros pendientes',  sub: 'Cola de aprobación de retiros'           },
  '/admin/comisiones':         { title: 'Comisiones',          sub: 'Ingresos por comisiones cobradas'    },
  '/admin/facturacion':        { title: 'Facturación',         sub: 'Comisiones por facturar a cada empresa'  },
  '/admin/demo':               { title: 'Cuenta demo',         sub: 'Empresa de ejemplo con dinero ficticio'  },
  '/admin/pagos-kushki':       { title: 'Pagos Kushki',        sub: 'Consignaciones con tarjeta y PSE'         },
  '/admin/datafonos':          { title: 'Datáfonos',           sub: 'Terminales Kushki One y cobros con tarjeta' },
  '/admin/vinculaciones':      { title: 'Vinculaciones',       sub: 'Documentos de clientes empresariales'    },
  '/admin/alertas':            { title: 'Alertas de riesgo',   sub: 'Detección de operaciones inusuales'      },
  '/admin/reportes':           { title: 'Reportes',            sub: 'Exportación y reportes regulatorios'     },
  '/admin/configuracion':      { title: 'Configuración',       sub: 'Parámetros del sistema'                  },
  '/admin/auditoria-admin':    { title: 'Auditoría admin',     sub: 'Registro de acciones administrativas'    },
  '/admin/auditoria-usuarios': { title: 'Auditoría usuarios',  sub: 'Cambios en cuentas de usuario'           },
};

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const router   = useRouter();
  const pathname = usePathname();
  const user     = useAuthStore(s => s.user);
  const logout   = useAuthStore(s => s.logout);
  const [search, setSearch] = useState('');
  const [menuAbierto, setMenuAbierto] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  // Tiempo real: el panel se actualiza solo cada vez que algo cambia en el sistema
  const enVivo = useTiempoReal(hydrated && !!user && user.rol === 'admin');

  // Espera a que zustand rehidrate desde localStorage antes de decidir si redirige.
  // Sin esto, una recarga completa manda al admin ya autenticado a /login.
  // useAuthStore.persist no existe durante el render en el servidor — esto debe vivir por completo en useEffect.
  useEffect(() => {
    if (useAuthStore.persist.hasHydrated()) { setHydrated(true); return; }
    return useAuthStore.persist.onFinishHydration(() => setHydrated(true));
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!user) { router.push('/login'); return; }
    if (user.rol !== 'admin') router.push('/dashboard');
  }, [user, hydrated]);

  // En celular el menú es un panel que se abre con ☰; al cambiar de sección se cierra solo
  useEffect(() => { setMenuAbierto(false); }, [pathname]);

  if (!hydrated || !user) return null;

  const initials   = user.nombre?.split(' ').slice(0,2).map((w:string) => w[0]).join('').toUpperCase() || 'AT';
  const pageInfo   = PAGE_TITLES[pathname] || { title: 'Admin', sub: '' };

  async function handleLogout() {
    await logout();
    router.push('/login');
  }

  const estado = ETIQUETA_ESTADO[enVivo];

  return (
    <div className="adm-shell">
      {menuAbierto && <div className="adm-backdrop" onClick={() => setMenuAbierto(false)} aria-hidden="true" />}

      <aside className={`adm-sidebar${menuAbierto ? ' abierto' : ''}`}>
        <div className="tp-sidebar-logo">
          <button className="tp-icon-button adm-menu-close" onClick={() => setMenuAbierto(false)} aria-label="Cerrar menú"><X size={16} /></button>
          <Logo height={32} />
          <span className="tp-sidebar-badge">Panel de administración</span>
        </div>

        <nav className="tp-sidebar-nav">
          {NAV.map(group => (
            <div key={group.section} className="tp-nav-group">
              <p>{group.section}</p>
              {group.items.map(item => {
                const active = pathname === item.href || (item.href !== '/admin' && pathname.startsWith(item.href));
                const Icon   = item.icon;
                return (
                  <Link key={item.href} href={item.href} className={`tp-nav-link ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
                    <Icon />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="tp-sidebar-footer">
          <div className="tp-sidebar-user">
            <div className="tp-avatar tp-avatar-sm">{initials}</div>
            <div>
              <strong>{user.nombre?.split(' ').slice(0,2).join(' ')}</strong>
              <span>Administrador</span>
            </div>
          </div>
          <button onClick={handleLogout} className="tp-logout-button"><LogOut size={16} /> Cerrar sesión</button>
        </div>
      </aside>

      <div className="adm-main">
        <header className="tp-topbar adm-topbar">
          <button className="tp-icon-button adm-menu-button" onClick={() => setMenuAbierto(true)} aria-label="Abrir menú"><Menu size={18} /></button>
          <div className="tp-topbar-title">
            <h1>{pageInfo.title}</h1>
            <p>{pageInfo.sub}</p>
          </div>
          <div className="tp-topbar-actions adm-topbar-actions">
            <div className="adm-buscar adm-search">
              <Search size={16} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar" aria-label="Buscar" />
            </div>
            <span className="tp-live adm-live" title="El panel se actualiza solo cada vez que algo cambia">
              <i style={{ background: estado.color }} />
              {estado.texto}
            </span>
            <ThemeToggle className="tp-icon-button" iconSize={16} />
            <NotificationBell />
            <div className="tp-avatar tp-avatar-sm adm-avatar">{initials}</div>
          </div>
        </header>

        <main className="adm-content">{children}</main>
      </div>
    </div>
  );
}
