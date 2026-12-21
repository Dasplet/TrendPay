'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, Camera, ChevronRight, LogOut, Lock, Pencil, ShieldCheck, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { StatusPill, UserAvatar } from '@/components/user/UserTheme';
import { Panel, PanelCabecera } from '@/components/user/piezas';
import { puede } from '@/lib/permisos';

export default function PerfilPage() {
  const user = useAuthStore((s) => s.user);
  const updateProfilePhoto = useAuthStore((s) => s.updateProfilePhoto);
  const logout = useAuthStore((s) => s.logout);
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function handleProfilePhoto(file?: File) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Selecciona una imagen válida');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error('La imagen debe pesar máximo 2 MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      updateProfilePhoto(reader.result as string);
      toast.success('Foto de perfil actualizada');
    };
    reader.onerror = () => toast.error('No se pudo cargar la imagen');
    reader.readAsDataURL(file);
  }

  const options = [
    ...(user?.cuentaPadre ? [] : [{ icon: <Lock size={16} />, title: 'Seguridad y PIN', desc: 'Cambiar PIN, verificación en dos pasos y sesiones activas', href: '/dashboard/seguridad' }]),
    ...(puede(user, 'retirar') ? [{ icon: <Building2 size={16} />, title: 'Bancos para retiro', desc: 'Vincular y administrar tus cuentas bancarias', href: '/dashboard/bancos' }] : []),
  ];

  // Solo datos reales de la cuenta: lo que no esté registrado no se muestra
  const datos: [string, string][] = ([
    ['Cédula', user?.cedula ? `CC ${user.cedula}` : ''],
    ['Correo', user?.correo ?? ''],
    ['Celular', user?.celular ?? ''],
    ['Ciudad', user?.ciudad ?? ''],
    ['Tipo de cuenta', user?.cuentaPadre ? `Tienda de ${user.cuentaPadre.nombre}` : 'Cuenta principal'],
  ] as [string, string][]).filter(([, v]) => !!v);

  async function cerrarSesion() {
    await logout();
    router.push('/login');
  }

  return (
    <div className="tp-user-page tp-profile-page">
      <Panel className="tp-panel-angosto">
        <div className="tp-profile-hero">
          <div className="tp-avatar-wrap">
            <UserAvatar user={user} size="lg" />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="tp-hidden-file"
              onChange={(event) => handleProfilePhoto(event.target.files?.[0])}
            />
            <button type="button" onClick={() => fileInputRef.current?.click()} aria-label="Cambiar foto de perfil"><Camera size={14} /></button>
          </div>
          <div>
            <h2>{user?.nombre}</h2>
            <p>CC {user?.cedula}{user?.ciudad ? ` · ${user.ciudad}` : ''}{user?.cuentaPadre ? ` · Tienda de ${user.cuentaPadre.nombre}` : ''}</p>
            <div className="tp-profile-actions">
              <StatusPill tone={user?.kycVerificado ? 'success' : 'muted'}><ShieldCheck size={16} /> {user?.kycVerificado ? 'Identidad verificada' : 'Identidad sin verificar'}</StatusPill>
              <Link href="/dashboard/perfil/editar"><Pencil size={16} /> Editar información</Link>
              {user?.avatarDataUrl && <button type="button" onClick={() => { updateProfilePhoto(null); toast.success('Foto eliminada'); }}><Trash2 size={16} /> Quitar foto</button>}
            </div>
          </div>
        </div>
      </Panel>

      <Panel className="tp-panel-angosto">
        <PanelCabecera title="Datos de la cuenta" />
        <div className="tp-profile-list">
          {datos.map(([etiqueta, valor]) => (
            <div key={etiqueta} className="tp-profile-row"><span>{etiqueta}</span><strong>{valor}</strong></div>
          ))}
        </div>
      </Panel>

      {options.length > 0 && (
      <Panel className="tp-panel-angosto">
        <PanelCabecera title="Tu cuenta" />
        <div className="tp-profile-list">
          {options.map((item) => (
            <Link key={item.title} href={item.href} className="tp-profile-option">
              <span className="tp-op-icon">{item.icon}</span>
              <div><strong>{item.title}</strong><small>{item.desc}</small></div>
              <ChevronRight size={16} />
            </Link>
          ))}
        </div>
      </Panel>
      )}

      <button type="button" onClick={cerrarSesion} className="tp-profile-logout"><LogOut size={16} /> Cerrar sesión</button>
    </div>
  );
}
