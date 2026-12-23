import axios, { AxiosInstance, AxiosError } from 'axios';
import { pedirCodigo2fa } from './codigo2fa';

export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

let isRefreshing = false;
let failedQueue: Array<{ resolve: Function; reject: Function }> = [];

function processQueue(error: any, token: string | null = null) {
  failedQueue.forEach(p => error ? p.reject(error) : p.resolve(token));
  failedQueue = [];
}

export const api: AxiosInstance = axios.create({
  baseURL: `${API_URL}/api`,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true, // send cookies
});

// ── Attach token ──
api.interceptors.request.use(config => {
  const token = localStorage.getItem('accessToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Para que el servidor sepa cuál es esta sesión (se lee en cada intento: al renovar la sesión el token cambia)
  if (/^\/auth\/(sessions|logout)/.test(config.url ?? '')) {
    const sesion = localStorage.getItem('refreshToken');
    if (sesion) config.headers['X-Sesion-Actual'] = sesion;
  }
  return config;
});

// ── Auto refresh on 401 ──
api.interceptors.response.use(
  response => response,
  async (error: AxiosError) => {
    const original = error.config as any;
    // Operación sensible con la verificación en dos pasos encendida: se pide el código del correo y se repite la operación
    const datos = error.response?.data as { requiere2fa?: boolean; mensaje?: string } | undefined;
    if (error.response?.status === 403 && datos?.requiere2fa && (original._intentos2fa ?? 0) < 3) {
      const codigo = await pedirCodigo2fa(original._intentos2fa ? datos.mensaje : undefined);
      if (codigo) {
        original._intentos2fa = (original._intentos2fa ?? 0) + 1;
        original.headers['x-codigo-2fa'] = codigo;
        return api(original);
      }
    }
    // Al iniciar sesión un 401 es un PIN o código errado, no una sesión vencida: repetirlo contaría dos fallos
    const esIngreso = /^\/auth\/(passkey\/)?login/.test(original?.url ?? '');
    if (error.response?.status === 401 && !original._retry && !esIngreso) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(token => {
          original.headers.Authorization = `Bearer ${token}`;
          return api(original);
        });
      }
      original._retry = true;
      isRefreshing = true;
      try {
        const refreshToken = localStorage.getItem('refreshToken');
        const { data } = await axios.post(`${API_URL}/api/auth/refresh`, { refreshToken }, { withCredentials: true });
        const { accessToken, refreshToken: newRT } = data;
        localStorage.setItem('accessToken', accessToken);
        if (newRT) localStorage.setItem('refreshToken', newRT);
        processQueue(null, accessToken);
        original.headers.Authorization = `Bearer ${accessToken}`;
        return api(original);
      } catch (err) {
        processQueue(err, null);
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        window.location.href = '/login';
        throw err;
      } finally {
        isRefreshing = false;
      }
    }
    throw error;
  }
);

// ── Typed API calls ──
export const authApi = {
  login:      (data: { cedula: string; pin: string }) => api.post('/auth/login', data),
  verifyLogin2fa: (data: { cedula: string; otp: string }) => api.post('/auth/login/verify-2fa', data),
  register:   (data: any) => api.post('/auth/register', data),
  logout:     () => api.post('/auth/logout'),
  me:         () => api.get('/auth/me'),
  changePin:  (data: any) => api.put('/auth/change-pin', data),
  verifyPin:  (pin: string) => api.post('/auth/verify-pin', { pin }),
  sessions:            () => api.get('/auth/sessions'),
  revokeSession:       (id: string) => api.delete(`/auth/sessions/${id}`),
  revokeOtherSessions: () => api.post('/auth/sessions/revoke-others'),
  twofaEstado:     () => api.get('/auth/2fa/estado'),
  twofaSolicitar:  (data: { proposito: 'activar' | 'desactivar' | 'operacion'; pin?: string }) => api.post('/auth/2fa/solicitar', data),
  twofaActivar:    (data: { codigo: string }) => api.post('/auth/2fa/activar', data),
  twofaDesactivar: (data: { pin: string; codigo: string }) => api.post('/auth/2fa/desactivar', data),
};

export const passkeyApi = {
  listar:           () => api.get('/auth/passkey'),
  registroOpciones: () => api.post('/auth/passkey/registro/opciones', {}),
  registroVerificar: (data: { respuesta: unknown; desafio: string; nombre?: string }) => api.post('/auth/passkey/registro/verificar', data),
  quitar:           (id: string) => api.delete(`/auth/passkey/${id}`),
  loginOpciones:    () => api.post('/auth/passkey/login/opciones', {}),
  loginVerificar:   (data: { respuesta: unknown; desafio: string }) => api.post('/auth/passkey/login/verificar', data),
};

export const llavesBrebApi = {
  listar: () => api.get('/llaves-breb'),
  crear:  (data: { tipo: string; valor: string; alias?: string }) => api.post('/llaves-breb', data),
  quitar: (id: string) => api.delete(`/llaves-breb/${id}`),
};

export const usersApi = {
  updateProfile: (data: any) => api.put('/users/profile', data),
};

export const bankAccountsApi = {
  list:   () => api.get('/bank-accounts'),
  create: (data: any) => api.post('/bank-accounts', data),
  remove: (id: string) => api.delete(`/bank-accounts/${id}`),
};

export const walletApi = {
  balance:    () => api.get('/wallet/balance'),
  saldoMensual: (meses = 6) => api.get('/wallet/saldo-mensual', { params: { meses } }),
  comision:   () => api.get('/wallet/comision'),
  comisionesDelMes: (mes: string) => api.get('/wallet/comisiones', { params: { mes } }),
  history:    (params?: any) => api.get('/wallet/history', { params }),
};

export const banksApi = {
  list: () => api.get('/banks'),
};

export const withdrawalsApi = {
  create:  (data: any) => api.post('/withdrawals', data),
  history: (periodo?: string) => api.get('/withdrawals/me', { params: periodo ? { periodo } : {} }),
  modo:    () => api.get('/withdrawals/modo'),
};

export const kushkiApi = {
  consignarTarjeta: (token: string, monto: number) => api.post('/kushki/consignar/tarjeta', { token, monto }),
  iniciarPSE: (data: { token: string; monto: number; documentType: string; documentNumber: string; email: string; nombreCompleto: string; telefono?: string }) =>
    api.post('/kushki/consignar/pse/iniciar', data),
  confirmarPSE: (token: string) => api.post('/kushki/consignar/pse/confirmar', { token }),
  metodos: () => api.get('/kushki/metodos'),
  iniciarBreB: (monto: number) => api.post('/kushki/consignar/breb/iniciar', { monto }),
  // motivo 'vencido': la app lo anula porque se acabó el contador; si no, lo canceló la tienda
  cancelarBreB: (token: string, motivo: 'cancelado_tienda' | 'vencido' = 'cancelado_tienda') => api.post('/kushki/consignar/breb/cancelar', { token, motivo }),
  consignaciones: () => api.get('/kushki/consignaciones'),
  rechazos: (periodo: string) => api.get('/kushki/rechazos', { params: { periodo } }),
};

// Cobros con datáfono (Kushki One): la cuenta elige un terminal y un monto; el resultado se consulta hasta que termina
export const datafonosApi = {
  terminales: () => api.get('/datafonos/terminales'),
  cobrar:     (terminalId: string, monto: number) => api.post('/datafonos/cobros', { terminalId, monto }),
  cobro:      (id: string) => api.get(`/datafonos/cobros/${id}`),
  cobros:     () => api.get('/datafonos/cobros'),
  resumen:    (periodo: string) => api.get('/datafonos/resumen', { params: { periodo } }),
  reembolsar: (id: string) => api.post(`/datafonos/cobros/${id}/reembolsar`),
  // Modo caja: el cajero anota en el datáfono el monto de la venta que acaba de cobrar
  anotarVenta:  (terminalId: string, monto: number) => api.post('/datafonos/caja/ventas', { terminalId, monto }),
  ventasCaja:   (terminalId: string) => api.get('/datafonos/caja/ventas', { params: { terminalId } }),
  borrarAnotacion: (id: string) => api.delete(`/datafonos/caja/ventas/${id}`),
  admin: {
    resumen:       (periodo: string) => api.get('/datafonos/admin/resumen', { params: { periodo } }),
    terminales:    () => api.get('/datafonos/admin/terminales'),
    crearTerminal: (data: { serial: string; alias: string; titularId: string; sedeId?: string | null; modelo?: string }) => api.post('/datafonos/admin/terminales', data),
    probarTerminal: (id: string) => api.post(`/datafonos/admin/terminales/${id}/probar`),
    editarTerminal: (id: string, data: { alias?: string; sedeId?: string | null; activo?: boolean }) => api.put(`/datafonos/admin/terminales/${id}`, data),
    config:        () => api.get('/datafonos/admin/config'),
    guardarConfig: (comisionPct: number) => api.put('/datafonos/admin/config', { comisionPct }),
    guardarCredenciales: (titularId: string, datos: { webhookSecret?: string; businessCode?: string; canal?: 'datafono' | 'web'; kushkiOneCode?: string }) => api.put(`/datafonos/admin/empresas/${titularId}/business-code`, datos),
    sincronizar: (titularId: string, desde?: string) => api.post(`/datafonos/admin/empresas/${titularId}/sincronizar`, desde ? { desde } : {}),
    identificarDatafonos: (titularId: string, dias: number) => api.post(`/datafonos/admin/empresas/${titularId}/identificar-datafonos`, { dias }),
    importarVentas: (cuentaId: string, archivo: File) => {
      const datos = new FormData();
      datos.append('archivo', archivo);
      return api.post(`/datafonos/admin/empresas/${cuentaId}/importar-ventas`, datos, { headers: { 'Content-Type': 'multipart/form-data' } });
    },
    guardarComisionEmpresa: (titularId: string, comisionPct: number | null) => api.put(`/datafonos/admin/empresas/${titularId}/comision`, { comisionPct }),
    recalcularComision: (params: { desde: string; hasta: string; pct?: number; fija?: number; titularId?: string }) => api.get('/datafonos/admin/recalcular-comision', { params }),
    aplicarComision: (datos: { desde: string; hasta: string; pct: number; fija: number; titularId?: string }) => api.post('/datafonos/admin/recalcular-comision', { ...datos, confirmar: true }),
    quitarBusinessCode: (titularId: string) => api.delete(`/datafonos/admin/empresas/${titularId}/business-code`),
    cobros:        () => api.get('/datafonos/admin/cobros'),
  },
};

export const notificationsApi = {
  list:    () => api.get('/users/notifications'),
  readAll: () => api.put('/users/notifications/read'),
  delete:  (id: string) => api.delete(`/users/notifications/${id}`),
  clear:   () => api.delete('/users/notifications'),
};

export const demoApi = {
  reiniciar:      () => api.post('/demo/reiniciar'),
  cuentas:        () => api.get('/demo/admin'),
  crear:          (data: { cedula: string; nombre: string; pin: string }) => api.post('/demo/admin', data),
  reiniciarAdmin: (id: string) => api.post(`/demo/admin/${id}/reiniciar`),
  eliminarAdmin:  (id: string) => api.delete(`/demo/admin/${id}`),
};

export const adminApi = {
  metrics:      (periodo?: string, comercio?: string) => api.get('/admin/metrics', { params: { periodo, comercio: comercio || undefined } }),
  users:        (params?: any) => api.get('/admin/users', { params }),
  transactions: (params?: any) => api.get('/admin/transactions', { params }),
  chart:        (periodo: string, comercio?: string) => api.get('/admin/dashboard-chart', { params: { periodo, comercio: comercio || undefined } }),
  createUser:   (data: any) => api.post('/admin/users', data),
  updateUser:   (id: string, data: any) => api.put(`/admin/users/${id}`, data),
  deleteUser:   (id: string) => api.delete(`/admin/users/${id}`),
  cancelarEliminacion: (id: string) => api.post(`/admin/users/${id}/cancelar-eliminacion`),
  pending:      () => api.get('/withdrawals/pending'),
  withdrawalsAll: () => api.get('/withdrawals'),
  approveWD:    (id: string, manual = false) => api.put(`/withdrawals/${id}/approve`, { manual }),
  rejectWD:     (id: string, motivo: string) => api.put(`/withdrawals/${id}/reject`, { motivo }),
  kushkiWD:     (id: string) => api.get(`/withdrawals/${id}/kushki`),
  respuestasWD: (id: string) => api.get(`/withdrawals/${id}/respuestas`),
  vinculaciones:        () => api.get('/admin/vinculaciones'),
  vinculacion:          (id: string) => api.get(`/admin/vinculaciones/${id}`),
  crearVinculacion:     (data: { razonSocial: string; nit?: string; contactoNombre: string; contactoCorreo: string }) => api.post('/admin/vinculaciones', data),
  archivoVinculacion:   (id: string, tipo: string) => api.get(`/admin/vinculaciones/${id}/documentos/${tipo}/archivo`),
  revisarDocVinculacion: (id: string, tipo: string, data: { estado: 'aprobado' | 'rechazado'; motivo?: string }) => api.put(`/admin/vinculaciones/${id}/documentos/${tipo}`, data),
  decidirVinculacion:   (id: string, data: { decision: 'aprobar' | 'solicitar_correccion' | 'rechazar'; mensaje?: string }) => api.put(`/admin/vinculaciones/${id}/decision`, data),
  enlaceVinculacion:    (id: string) => api.post(`/admin/vinculaciones/${id}/enlace`),
  enviarContrato:       (id: string, archivo: File) => {
    const form = new FormData();
    form.append('archivo', archivo);
    return api.post(`/admin/vinculaciones/${id}/contrato`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  revisarContrato:      (id: string, data: { decision: 'aprobar' | 'rechazar'; motivo?: string }) => api.put(`/admin/vinculaciones/${id}/contrato`, data),
  eliminarVinculacion:  (id: string, confirmarRevision = false) => api.delete(`/admin/vinculaciones/${id}`, { params: confirmarRevision ? { confirmar: 'revision' } : {} }),
  kushkiPagos:     (params?: any) => api.get('/admin/kushki/pagos', { params }),
  kushkiRevisarPago: (id: string) => api.post(`/admin/kushki/pagos/${id}/revisar`),
  kushkiConciliar: () => api.post('/admin/kushki/conciliar'),
  kushkiWebhooks:  () => api.get('/admin/kushki/webhooks'),
  seguridadEstado: () => api.get('/admin/seguridad/estado'),
  kushkiComercios: (params?: { q?: string; page?: number; limit?: number; todos?: number }) => api.get('/admin/kushki/comercios', { params }),
  kushkiGuardarComercio: (userId: string, data: { publicMerchantId: string; privateMerchantId: string; ambiente: string; activo: boolean }) =>
    api.put(`/admin/kushki/comercios/${userId}`, data),
  kushkiGuardarFirmaWebhook: (userId: string, webhookSecret: string) => api.put(`/admin/kushki/comercios/${userId}/webhook-secret`, { webhookSecret }),
  kushkiVerificarComercio: (userId: string) => api.post(`/admin/kushki/comercios/${userId}/verificar`),
  kushkiQuitarComercio: (userId: string) => api.delete(`/admin/kushki/comercios/${userId}`),
  kushkiDispersionComercio: (userId: string, modo: 'manual' | 'trendpay' | 'branch') => api.put(`/admin/kushki/comercios/${userId}/dispersion`, { modo }),
  kushkiConfigTransferencias: () => api.get('/admin/kushki/config-transferencias'),
  kushkiProbarTokenBreB: (monto?: number) => api.post('/admin/kushki/bre-b/probar-token', monto ? { monto } : {}),
  kushkiLimpiarWebhooks: () => api.delete('/admin/kushki/webhooks'),
  limitesRetiro:  () => api.get('/admin/limites-retiro'),
  guardarLimiteRetiro: (limite: number | null, titularId?: string) => api.put('/admin/limites-retiro', { limite, titularId }),
  comision:       () => api.get('/admin/comision'),
  guardarComision: (cambios: { comisionPct?: number; comisionBrebPct?: number; comisionFija?: number }) => api.put('/admin/comision', cambios),
  rentabilidad: (periodo: string, comercio?: string) => api.get('/admin/rentabilidad', { params: { periodo, comercio: comercio || undefined } }),
  tarifasKushki: () => api.get('/admin/tarifas-kushki'),
  facturacion: (mes: string) => api.get('/admin/facturacion', { params: { mes } }),
  guardarTarifasKushki: (tarifas: unknown) => api.put('/admin/tarifas-kushki', tarifas),
};
