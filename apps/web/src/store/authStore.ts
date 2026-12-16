import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { startAuthentication } from '@simplewebauthn/browser';
import { authApi, passkeyApi } from '@/lib/api';
import type { Permisos } from '@/lib/permisos';

export interface User {
  id: string;
  cedula: string;
  nombre: string;
  correo: string;
  celular?: string;
  ciudad?: string;
  rol: string;
  subRol?: string;
  saldo: number | null; // null cuando la subcuenta no tiene permiso para ver el saldo
  walletId?: string;
  permisos?: Permisos;
  eliminacionProgramadaAt?: string | null; // la cuenta se elimina ese día: hasta entonces solo puede retirar su saldo
  cuentaPadre?: { id: string; nombre: string } | null;
  kycVerificado: boolean;
  esDemo?: boolean; // cuenta de demostración: el dinero es ficticio
  requiere2fa?: boolean; // verificación en dos pasos encendida
  avatarDataUrl?: string | null;
}

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isLoading: boolean;
  login: (cedula: string, pin: string) => Promise<{ requiere2fa: boolean; mensaje?: string }>;
  verifyLogin2fa: (cedula: string, otp: string) => Promise<void>;
  loginConBiometria: () => Promise<void>;
  register: (data: any) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateBalance: (saldo: number) => void;
  updateProfilePhoto: (avatarDataUrl: string | null) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      isLoading: false,

      login: async (cedula, pin) => {
        set({ isLoading: true });
        try {
          const { data } = await authApi.login({ cedula, pin });
          if (!data.ok) throw new Error(data.mensaje);
          if (data.requiere2fa) {
            set({ isLoading: false });
            return { requiere2fa: true, mensaje: data.mensaje };
          }
          localStorage.setItem('accessToken',  data.accessToken);
          localStorage.setItem('refreshToken', data.refreshToken);
          set({ user: { ...data.usuario, avatarDataUrl: get().user?.id === data.usuario?.id ? get().user?.avatarDataUrl : data.usuario?.avatarDataUrl }, accessToken: data.accessToken, isLoading: false });
          return { requiere2fa: false };
        } catch (err: any) {
          set({ isLoading: false });
          throw new Error(err.response?.data?.mensaje || err.message || 'Error al iniciar sesión');
        }
      },

      verifyLogin2fa: async (cedula, otp) => {
        set({ isLoading: true });
        try {
          const { data } = await authApi.verifyLogin2fa({ cedula, otp });
          if (!data.ok) throw new Error(data.mensaje);
          localStorage.setItem('accessToken',  data.accessToken);
          localStorage.setItem('refreshToken', data.refreshToken);
          set({ user: { ...data.usuario, avatarDataUrl: get().user?.id === data.usuario?.id ? get().user?.avatarDataUrl : data.usuario?.avatarDataUrl }, accessToken: data.accessToken, isLoading: false });
        } catch (err: any) {
          set({ isLoading: false });
          throw new Error(err.response?.data?.mensaje || err.message || 'Código incorrecto');
        }
      },

      // Entrar con huella o rostro: el teléfono dice quién es la persona, sin escribir cédula ni PIN
      loginConBiometria: async () => {
        set({ isLoading: true });
        try {
          const { data: pedido } = await passkeyApi.loginOpciones();
          const respuesta = await startAuthentication(pedido.options);
          const { data } = await passkeyApi.loginVerificar({ respuesta, desafio: pedido.desafio });
          if (!data.ok) throw new Error(data.mensaje);
          localStorage.setItem('accessToken',  data.accessToken);
          localStorage.setItem('refreshToken', data.refreshToken);
          set({ user: { ...data.usuario, avatarDataUrl: get().user?.id === data.usuario?.id ? get().user?.avatarDataUrl : data.usuario?.avatarDataUrl }, accessToken: data.accessToken, isLoading: false });
        } catch (err: any) {
          set({ isLoading: false });
          if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') throw new Error('Cancelaste la huella o el rostro. Intenta de nuevo o usa tu PIN.');
          throw new Error(err.response?.data?.mensaje || err.message || 'No se pudo entrar con huella o rostro');
        }
      },

      register: async (formData) => {
        set({ isLoading: true });
        try {
          const { data } = await authApi.register(formData);
          if (!data.ok) throw new Error(data.mensaje);
          localStorage.setItem('accessToken',  data.accessToken);
          localStorage.setItem('refreshToken', data.refreshToken);
          set({ user: { ...data.usuario, avatarDataUrl: get().user?.id === data.usuario?.id ? get().user?.avatarDataUrl : data.usuario?.avatarDataUrl }, accessToken: data.accessToken, isLoading: false });
        } catch (err: any) {
          set({ isLoading: false });
          throw new Error(err.response?.data?.mensaje || err.message || 'Error creando cuenta');
        }
      },

      logout: async () => {
        try { await authApi.logout(); } catch {}
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        set({ user: null, accessToken: null });
      },

      refreshUser: async () => {
        try {
          const { data } = await authApi.me();
          if (data.ok) {
            const current = get().user;
            set({ user: { ...data.usuario, avatarDataUrl: current?.id === data.usuario?.id ? current?.avatarDataUrl : data.usuario?.avatarDataUrl } });
          }
        } catch {}
      },

      updateBalance: (saldo) => {
        const user = get().user;
        if (user) set({ user: { ...user, saldo } });
      },

      updateProfilePhoto: (avatarDataUrl) => {
        const user = get().user;
        if (user) set({ user: { ...user, avatarDataUrl } });
      },
    }),
    {
      name: 'trendpay-auth',
      partialize: (state) => ({ user: state.user, accessToken: state.accessToken }),
    }
  )
);
