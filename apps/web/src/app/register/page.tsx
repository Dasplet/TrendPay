'use client';
import { useState } from 'react';
import { Logo } from '@/components/Logo';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';
import Link from 'next/link';
import {
  ArrowLeft, X, CheckCircle, AlertCircle, Delete, RefreshCw
} from 'lucide-react';
import { api } from '@/lib/api';
import toast from 'react-hot-toast';

const CIUDADES = ['Medellín','Bogotá','Cali','Barranquilla','Cartagena','Bucaramanga','Pereira','Manizales','Santa Marta','Cúcuta'];
type RegisterForm = { nombre: string; cedula: string; correo: string; celular: string; ciudad: string };

function Step1Identidad({ form, setField }: Readonly<{ form: RegisterForm; setField: (field: string, value: string) => void }>) {
  return (
    <>
      <div>
        <h1>¿Cómo te llamas?</h1>
        <p className="tp-nota">Tu nombre e identificación para verificar tu identidad</p>
      </div>
      <div className="tp-form-field">
        <label htmlFor="reg-nombre">Nombre completo *</label>
        <input id="reg-nombre" value={form.nombre} onChange={e=>setField('nombre',e.target.value)} placeholder="Ej. María Fernanda Ruiz" />
      </div>
      <div className="tp-form-field">
        <label htmlFor="reg-cedula">Número de cédula *</label>
        <input id="reg-cedula" type="tel" inputMode="numeric" value={form.cedula} onChange={e=>setField('cedula',e.target.value.replaceAll(/\D/g,''))} placeholder="Ej. 1098765432" maxLength={12} />
      </div>
    </>
  );
}

function EmailStatusIcon({ checking, ok, hasAt }: Readonly<{ checking: boolean; ok: boolean; hasAt: boolean }>) {
  if (checking) return <RefreshCw size={16} className="tp-gira" />;
  if (ok) return <CheckCircle size={16} className="tp-success" />;
  if (hasAt) return <AlertCircle size={16} className="tp-danger" />;
  return null;
}

function OtpVerifier({ otpSent, sendOtp, sendingOtp, otp, setOtp, verifyOtp, verifyingOtp, otpDebug }: Readonly<{
  otpSent: boolean; sendOtp: () => void; sendingOtp: boolean;
  otp: string; setOtp: (v: string) => void; verifyOtp: () => void; verifyingOtp: boolean; otpDebug: string;
}>) {
  if (!otpSent) {
    return (
      <button type="button" className="tp-button tp-button-secondary" onClick={sendOtp} disabled={sendingOtp}>
        {sendingOtp ? <><RefreshCw size={16} className="tp-gira" /> Enviando…</> : 'Enviar código de verificación'}
      </button>
    );
  }
  return (
    <div className="tp-form-field">
      <label htmlFor="reg-otp">
        Código enviado a tu correo
        {otpDebug && <span> [Sandbox: {otpDebug}]</span>}
      </label>
      <div className="tp-verificar">
        <input id="reg-otp" className="tp-codigo" type="tel" inputMode="numeric" maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replaceAll(/\D/g,''))} placeholder="000000" />
        <button type="button" className="tp-button tp-button-secondary" onClick={verifyOtp} disabled={otp.length<6||verifyingOtp}>
          {verifyingOtp ? <RefreshCw size={16} className="tp-gira" /> : 'Verificar'}
        </button>
      </div>
      <button type="button" className="tp-link-button" onClick={sendOtp}>Reenviar código</button>
    </div>
  );
}

function Step2Contacto({
  form, setField, checkEmail, checkingEmail, emailOk, otpVerified,
  otpSent, sendOtp, sendingOtp, otp, setOtp, verifyOtp, verifyingOtp, otpDebug,
}: Readonly<{
  form: RegisterForm; setField: (field: string, value: string) => void; checkEmail: () => void; checkingEmail: boolean;
  emailOk: boolean; otpVerified: boolean; otpSent: boolean; sendOtp: () => void; sendingOtp: boolean;
  otp: string; setOtp: (v: string) => void; verifyOtp: () => void; verifyingOtp: boolean; otpDebug: string;
}>) {
  return (
    <>
      <div>
        <h1>Verifica tu contacto</h1>
        <p className="tp-nota">Te enviaremos un código para confirmar tu identidad</p>
      </div>

      {/* Email */}
      <div className="tp-form-field">
        <label htmlFor="reg-correo">Correo electrónico *</label>
        <div className="tp-campo-estado">
          <input id="reg-correo" type="email" value={form.correo} onChange={e=>setField('correo',e.target.value)} onBlur={checkEmail} placeholder="correo@ejemplo.com" />
          <span><EmailStatusIcon checking={checkingEmail} ok={emailOk} hasAt={form.correo.includes('@')} /></span>
        </div>
        {emailOk && !otpVerified && <small className="tp-success">Correo válido</small>}
      </div>

      {/* Celular */}
      <div className="tp-form-field">
        <label htmlFor="reg-celular">Celular *</label>
        <input id="reg-celular" type="tel" value={form.celular} onChange={e=>setField('celular',e.target.value)} placeholder="300 000 0000" />
      </div>

      {/* Ciudad */}
      <div className="tp-form-field">
        <label htmlFor="reg-ciudad">Ciudad</label>
        <select id="reg-ciudad" value={form.ciudad} onChange={e=>setField('ciudad',e.target.value)}>
          <option value="">Selecciona tu ciudad</option>
          {CIUDADES.map(c=><option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {/* OTP */}
      {emailOk && !otpVerified && (
        <OtpVerifier otpSent={otpSent} sendOtp={sendOtp} sendingOtp={sendingOtp} otp={otp} setOtp={setOtp} verifyOtp={verifyOtp} verifyingOtp={verifyingOtp} otpDebug={otpDebug} />
      )}

      {otpVerified && <p className="tp-acceso-ok"><CheckCircle size={16} /> Identidad verificada</p>}
    </>
  );
}

function PinKey({ k, pin, setPin }: Readonly<{ k: string; pin: string; setPin: React.Dispatch<React.SetStateAction<string>> }>) {
  const isDel = k === 'del';
  function press() {
    if (isDel) setPin(p => p.slice(0, -1));
    else if (pin.length < 4) setPin(p => p + k);
  }
  return (
    <button type="button" onClick={press} aria-label={isDel ? 'Borrar' : undefined}>
      {isDel ? <Delete size={20} /> : k}
    </button>
  );
}

function Step3Pin({ pin, setPin }: Readonly<{ pin: string; setPin: React.Dispatch<React.SetStateAction<string>> }>) {
  return (
    <>
      <div>
        <h1>Crea tu PIN secreto</h1>
        <p className="tp-nota">4 dígitos para aprobar tus transacciones. Nunca lo compartas.</p>
      </div>
      <div className="tp-pin">
        <div className="tp-pin-bloques" role="img" aria-label={`${pin.length} de 4 dígitos`}>
          {[0,1,2,3].map(i => <i key={i} className={i < pin.length ? 'lleno' : ''} />)}
        </div>
        <div className="tp-teclado">
          {['1','2','3','4','5','6','7','8','9','gap','0','del'].map(k => (
            k==='gap' ? <div key={k}/> : <PinKey key={k} k={k} pin={pin} setPin={setPin} />
          ))}
        </div>
      </div>
    </>
  );
}

const SUMMARY_ROWS: { label: string; field: keyof RegisterForm; fallback?: string }[] = [
  { label:'Nombre', field:'nombre' },
  { label:'Cédula', field:'cedula' },
  { label:'Correo', field:'correo' },
  { label:'Celular', field:'celular', fallback:'—' },
  { label:'Ciudad', field:'ciudad', fallback:'—' },
];

function Step4Resumen({ form }: Readonly<{ form: RegisterForm }>) {
  return (
    <>
      <div>
        <h1>Revisa tus datos</h1>
        <p className="tp-nota">Así quedará tu cuenta</p>
      </div>
      <div className="tp-resumen">
        {SUMMARY_ROWS.map(row => (
          <div key={row.label} className="tp-profile-row"><span>{row.label}</span><strong>{form[row.field] || row.fallback}</strong></div>
        ))}
        <div className="tp-profile-row"><span>PIN</span><strong>••••</strong></div>
      </div>
    </>
  );
}

function ctaContent(isLoading: boolean, step: number) {
  if (isLoading) return <><RefreshCw size={16} className="tp-gira" /> Creando cuenta…</>;
  return step < 4 ? 'Continuar' : 'Crear mi cuenta';
}

function RegisterCta({ step, isLoading, disabled, onClick }: Readonly<{ step: number; isLoading: boolean; disabled: boolean; onClick: () => void }>) {
  return (
    <button type="button" className="tp-button tp-button-primary" onClick={onClick} disabled={disabled}>
      {ctaContent(isLoading, step)}
    </button>
  );
}

export default function RegisterPage() {
  const router    = useRouter();
  const register  = useAuthStore(s => s.register);
  const isLoading = useAuthStore(s => s.isLoading);

  const [step, setStep]             = useState(1);
  const [pin,  setPin]              = useState('');
  const [error, setError]           = useState('');
  const [emailOk, setEmailOk]       = useState(false);
  const [otpSent, setOtpSent]       = useState(false);
  const [otp, setOtp]               = useState('');
  const [otpVerified, setOtpVerified] = useState(false);
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [sendingOtp, setSendingOtp]   = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [otpDebug, setOtpDebug]     = useState('');

  const [form, setForm] = useState<RegisterForm>({ nombre:'', cedula:'', correo:'', celular:'', ciudad:'' });

  function setField(field: string, value: string) {
    setForm(f => ({ ...f, [field]: value }));
    setError('');
    if (field === 'correo') { setEmailOk(false); setOtpSent(false); setOtpVerified(false); setOtpDebug(''); }
  }

  async function checkEmail() {
    if (!form.correo.includes('@')) return;
    setCheckingEmail(true);
    try {
      const { data } = await api.post('/auth/validate-email', { correo: form.correo });
      setEmailOk(!!data.ok);
      if (!data.ok) setError(data.mensaje);
    } catch { setEmailOk(false); }
    finally { setCheckingEmail(false); }
  }

  async function sendOtp() {
    setSendingOtp(true);
    try {
      const { data } = await api.post('/auth/send-otp', { correo: form.correo });
      if (data.ok) { setOtpSent(true); toast.success(data.mensaje); if (data.otp_debug) setOtpDebug(data.otp_debug); }
      else setError(data.mensaje);
    } catch(e:any) { setError(e.response?.data?.mensaje || 'Error enviando código'); }
    finally { setSendingOtp(false); }
  }

  async function verifyOtp() {
    setVerifyingOtp(true);
    try {
      const { data } = await api.post('/auth/verify-otp', { correo: form.correo, otp });
      if (data.ok) { setOtpVerified(true); toast.success('Identidad verificada'); }
      else setError(data.mensaje);
    } catch(e:any) { setError(e.response?.data?.mensaje || 'Código incorrecto'); }
    finally { setVerifyingOtp(false); }
  }

  function nextStep() {
    setError('');
    if (step === 1) {
      if (form.nombre.length < 3) { setError('Ingresa tu nombre completo'); return; }
      if (!/^\d{6,}$/.test(form.cedula)) { setError('Cédula inválida — solo números, mín. 6 dígitos'); return; }
      setStep(2);
    } else if (step === 2) {
      if (!emailOk) { setError('Verifica que tu correo sea válido'); return; }
      if (!otpVerified) { setError('Debes verificar tu correo antes de continuar'); return; }
      if (!form.celular) { setError('Ingresa tu número de celular'); return; }
      setStep(3);
    } else if (step === 3) {
      if (pin.length < 4) { setError('Ingresa los 4 dígitos de tu PIN'); return; }
      setStep(4);
    }
  }

  async function handleRegister() {
    try {
      await register({ ...form, pin });
      router.replace('/dashboard');
    } catch(e:any) { setError(e.message); }
  }

  const STEPS = [{ n:1, label:'Identidad' },{ n:2, label:'Contacto' },{ n:3, label:'PIN' },{ n:4, label:'Confirmar' }];
  const ctaDisabled = isLoading || (step === 2 && !otpVerified);

  return (
    <main className="tp-acceso">
      <div className="tp-acceso-caja">
        <div className="tp-acceso-barra">
          <button type="button" className="tp-icon-button" aria-label="Volver" onClick={() => step > 1 ? setStep(step-1) : router.push('/login')}><ArrowLeft size={16}/></button>
          <Logo height={34} />
          <Link href="/login" className="tp-icon-button" aria-label="Cerrar"><X size={16}/></Link>
        </div>

        <ol className="tp-pasos">
          {STEPS.map(s => <li key={s.n} className={s.n <= step ? 'hecho' : ''} aria-current={s.n === step ? 'step' : undefined}>{s.label}</li>)}
        </ol>

        <div className="tp-acceso-tarjeta">
          {step === 1 && <Step1Identidad form={form} setField={setField} />}

          {step === 2 && (
            <Step2Contacto
              form={form} setField={setField} checkEmail={checkEmail} checkingEmail={checkingEmail}
              emailOk={emailOk} otpVerified={otpVerified} otpSent={otpSent} sendOtp={sendOtp} sendingOtp={sendingOtp}
              otp={otp} setOtp={setOtp} verifyOtp={verifyOtp} verifyingOtp={verifyingOtp} otpDebug={otpDebug}
            />
          )}

          {step === 3 && <Step3Pin pin={pin} setPin={setPin} />}

          {step === 4 && <Step4Resumen form={form} />}

          {error && <p role="alert" className="tp-acceso-error"><AlertCircle size={16}/> {error}</p>}

          <RegisterCta step={step} isLoading={isLoading} disabled={ctaDisabled} onClick={step < 4 ? nextStep : handleRegister} />
        </div>

        <p className="tp-acceso-pie">¿Ya tienes cuenta? <Link href="/login" className="tp-enlace">Iniciar sesión</Link></p>
      </div>
    </main>
  );
}
