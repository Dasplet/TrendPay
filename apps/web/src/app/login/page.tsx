'use client';
import { useEffect, useState } from 'react';
import { Logo } from '@/components/Logo';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';
import { AlertCircle, Delete, Fingerprint } from 'lucide-react';
import { biometriaActivadaAqui, dispositivoSoportaBiometria } from '@/lib/biometria';
import { ThemeToggle } from '@/components/ThemeToggle';
import { enfocar } from '@/lib/enfocar';

export default function LoginPage() {
  const router   = useRouter();
  const login    = useAuthStore(s => s.login);
  const verifyLogin2fa = useAuthStore(s => s.verifyLogin2fa);
  const loginConBiometria = useAuthStore(s => s.loginConBiometria);
  const isLoading = useAuthStore(s => s.isLoading);

  const [cedula, setCedula] = useState('');
  const [pin, setPin]       = useState('');
  const [error, setError]   = useState('');
  const [step, setStep]     = useState<'credenciales' | '2fa'>('credenciales');
  const [twofaMsg, setTwofaMsg] = useState('');
  const [otp, setOtp]       = useState('');
  // El botón de huella/rostro solo aparece en el dispositivo donde la persona lo activó
  const [verBiometria, setVerBiometria] = useState(false);
  useEffect(() => { if (biometriaActivadaAqui()) void dispositivoSoportaBiometria().then(setVerBiometria); }, []);

  async function handleBiometria() {
    setError('');
    try {
      await loginConBiometria();
      goToDashboard();
    } catch (err: any) {
      setError(err.message);
    }
  }

  function handlePinKey(k: string) {
    if (k === 'x') { setPin(p => p.slice(0, -1)); return; }
    if (pin.length < 4) setPin(p => p + k);
  }

  function goToDashboard() {
    const user = useAuthStore.getState().user;
    if (user?.rol === 'admin') router.push('/admin');
    else router.push('/dashboard');
  }

  async function handleLogin() {
    if (!cedula || cedula.length < 6) { setError('Ingresa tu número de cédula'); return; }
    if (pin.length !== 4) { setError('Ingresa tu PIN de 4 dígitos'); return; }
    setError('');
    try {
      const result = await login(cedula, pin);
      if (result.requiere2fa) {
        setTwofaMsg(result.mensaje || 'Te enviamos un código de verificación');
        setStep('2fa');
        return;
      }
      goToDashboard();
    } catch (err: any) {
      setError(err.message);
      setPin('');
    }
  }

  async function handleVerify2fa() {
    if (otp.length < 4) { setError('Ingresa el código que te enviamos'); return; }
    setError('');
    try {
      await verifyLogin2fa(cedula, otp);
      goToDashboard();
    } catch (err: any) {
      setError(err.message);
      setOtp('');
    }
  }

  return (
    <main className="tp-acceso">
      <div className="tp-acceso-tema"><ThemeToggle className="tp-icon-button" iconSize={16} /></div>
      <div className="tp-acceso-caja">
        <div className="tp-acceso-marca">
          <Logo height={52} />
          <p>Billetera y cobros para comercios</p>
        </div>

        <div className="tp-acceso-tarjeta">
          {step === 'credenciales' ? (
            <>
              <div className="tp-form-field">
                <label htmlFor="login-cedula">Número de cédula</label>
                <input
                  id="login-cedula"
                  type="tel"
                  inputMode="numeric"
                  placeholder="Ej. 1023456789"
                  value={cedula}
                  onChange={e => setCedula(e.target.value.replaceAll(/\D/g, ''))}
                />
              </div>

              <fieldset className="tp-pin">
                <legend>PIN de 4 dígitos</legend>
                <div className="tp-pin-bloques" role="img" aria-label={`${pin.length} de 4 dígitos`}>
                  {[0,1,2,3].map(i => <i key={i} className={i < pin.length ? 'lleno' : ''} />)}
                </div>
                <div className="tp-teclado">
                  {['1','2','3','4','5','6','7','8','9','gap','0','x'].map((k) => (
                    k === 'gap' ? <div key={k} /> :
                    <button key={k} type="button" onClick={() => handlePinKey(k)} aria-label={k === 'x' ? 'Borrar' : undefined}>
                      {k === 'x' ? <Delete size={20} /> : k}
                    </button>
                  ))}
                </div>
              </fieldset>

              {error && <p role="alert" className="tp-acceso-error"><AlertCircle size={16} /> {error}</p>}

              <button type="button" className="tp-button tp-button-primary" onClick={handleLogin} disabled={isLoading || pin.length < 4 || cedula.length < 6}>
                {isLoading ? 'Verificando…' : 'Ingresar'}
              </button>

              {verBiometria && (
                <button type="button" className="tp-button tp-button-secondary" onClick={handleBiometria} disabled={isLoading}>
                  <Fingerprint size={18} /> Entrar con huella o rostro
                </button>
              )}
            </>
          ) : (
            <>
              <div>
                <h1>Verificación en dos pasos</h1>
                <p className="tp-nota">{twofaMsg}</p>
              </div>

              <div className="tp-form-field">
                <label htmlFor="login-otp">Código de verificación</label>
                <input
                  id="login-otp"
                  className="tp-codigo"
                  type="tel"
                  inputMode="numeric"
                  ref={enfocar}
                  maxLength={6}
                  placeholder="000000"
                  value={otp}
                  onChange={e => setOtp(e.target.value.replaceAll(/\D/g, ''))}
                />
              </div>

              {error && <p role="alert" className="tp-acceso-error"><AlertCircle size={16} /> {error}</p>}

              <button type="button" className="tp-button tp-button-primary" onClick={handleVerify2fa} disabled={isLoading || otp.length < 4}>
                {isLoading ? 'Verificando…' : 'Confirmar código'}
              </button>
              <button type="button" className="tp-button tp-button-ghost" onClick={() => { setStep('credenciales'); setOtp(''); setError(''); }}>
                Volver a intentar
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
