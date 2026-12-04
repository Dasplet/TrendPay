// Huella o rostro del teléfono (WebAuthn / passkeys). El botón de ingreso solo se muestra en los dispositivos donde la persona la activó.
const MARCA = 'tp-biometria';

export async function dispositivoSoportaBiometria(): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}

export const biometriaActivadaAqui = () => typeof window !== 'undefined' && localStorage.getItem(MARCA) === '1';
export const marcarBiometriaActivada = (si: boolean) => { if (si) localStorage.setItem(MARCA, '1'); else localStorage.removeItem(MARCA); };

// El navegador cancela con un error con este nombre cuando la persona cierra la ventana de huella/rostro
export const fueCancelado = (err: any) => err?.name === 'NotAllowedError' || err?.name === 'AbortError';
