import { useState, type FormEvent } from 'react';
import { slugify, isValidSlug } from '@echo/shared';
import { sb, ok } from '../lib/supabase';
import { clearRecovery, useWorkspace } from '../lib/workspace';
import { Icon } from '../components/icons';
import { toast } from '../components/ui';

type Mode = 'signin' | 'signup' | 'forgot';

function Side() {
  return (
    <div className="auth-side">
      <div className="brand" style={{ border: 0, padding: 0 }}><Icon name="logo" size={22} /> Echo Chamber</div>
      <div>
        <h1 style={{ fontSize: 28, maxWidth: 440, lineHeight: 1.25 }}>Your rooms, racks and sensors in one place.</h1>
        <ul>
          <li><Icon name="cube" /><span>Model each room in 3D and see where every device sits.</span></li>
          <li><Icon name="bolt" /><span>Live readings from your sensors, with their full history.</span></li>
          <li><Icon name="alert" /><span>An alert when a reading passes the limits you set.</span></li>
          <li><Icon name="spark" /><span>An assistant that answers from your own data and says what is a guess.</span></li>
        </ul>
      </div>
      <div className="faint small">Only members of a workspace can see its data.</div>
    </div>
  );
}

export function AuthPage() {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setInfo(null);
    try {
      if (mode === 'signin') {
        const { error } = await sb().auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === 'signup') {
        if (password.length < 8) throw new Error('Use at least 8 characters for the password.');
        const { data, error } = await sb().auth.signUp({ email, password, options: { data: { full_name: name }, emailRedirectTo: window.location.origin } });
        if (error) throw error;
        if (!data.session) setInfo('Check your inbox to confirm your email, then sign in.');
      } else {
        const { error } = await sb().auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/` });
        if (error) throw error;
        setInfo('If an account exists for this email, a reset link is on its way.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <Side />
      <main className="auth-main">
        <form className="auth-card stack" onSubmit={submit}>
          <div>
            <h1>{mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create your account' : 'Reset password'}</h1>
            <p className="muted" style={{ margin: 0 }}>{mode === 'forgot' ? 'We will email you a secure reset link.' : 'Use your work email.'}</p>
          </div>
          {mode === 'signup' && <label className="field"><span>Full name</span><input className="input" value={name} onChange={e => setName(e.target.value)} autoComplete="name" maxLength={120} /></label>}
          <label className="field"><span>Email</span><input className="input" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>
          {mode !== 'forgot' && <label className="field"><span>Password</span><input className="input" type="password" required minLength={mode === 'signup' ? 8 : 1} value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>}
          {error && <div className="error-text" role="alert">{error}</div>}
          {info && <div className="notice ok">{info}</div>}
          <button className="btn primary" disabled={busy} type="submit" style={{ height: 38 }}>{busy && <span className="spinner" />}{mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : 'Send reset link'}</button>
          <div className="row between small">
            {mode === 'signin' ? <a href="#" onClick={e => { e.preventDefault(); setMode('forgot'); }}>Forgot password?</a> : <a href="#" onClick={e => { e.preventDefault(); setMode('signin'); }}>Back to sign in</a>}
            {mode === 'signin' && <a href="#" onClick={e => { e.preventDefault(); setMode('signup'); }}>Create an account</a>}
          </div>
        </form>
      </main>
    </div>
  );
}

export function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="auth"><Side />
      <main className="auth-main">
        <form className="auth-card stack" onSubmit={async e => {
          e.preventDefault(); setBusy(true); setError(null);
          const { error } = await sb().auth.updateUser({ password });
          setBusy(false);
          if (error) return setError(error.message);
          toast('Password updated', 'success');
          clearRecovery();
        }}>
          <h1>Choose a new password</h1>
          <label className="field"><span>New password</span><input className="input" type="password" minLength={8} required value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></label>
          {error && <div className="error-text">{error}</div>}
          <button className="btn primary" disabled={busy}>{busy && <span className="spinner" />}Update password</button>
        </form>
      </main>
    </div>
  );
}

export function OnboardingPage() {
  const ws = useWorkspace();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const effective = touched ? slug : slugify(name, '');
  return (
    <div className="auth"><Side />
      <main className="auth-main">
        <form className="auth-card stack" onSubmit={async e => {
          e.preventDefault(); setBusy(true); setError(null);
          try {
            if (!isValidSlug(effective)) throw new Error('The identifier must be 1–32 lowercase letters, digits or dashes.');
            ok(await sb().rpc('create_organization', { p_name: name.trim(), p_slug: effective }));
            await ws.reload(['orgs']);
          } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
        }}>
          <div><h1>Create your workspace</h1><p className="muted" style={{ margin: 0 }}>A workspace holds your buildings, rooms and devices. Nobody else can see it.</p></div>
          <label className="field"><span>Workspace name</span><input className="input" required maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="Ahmed Labs" /></label>
          <label className="field"><span>MQTT namespace</span>
            <input className="input mono" value={effective} onChange={e => { setTouched(true); setSlug(e.target.value.toLowerCase()); }} placeholder="ahmed" maxLength={32} />
            <small>Your devices publish under <code>echo/{effective || '…'}/…</code>. It can't be changed later and never contains your email.</small>
          </label>
          {error && <div className="error-text">{error}</div>}
          <button className="btn primary" disabled={busy || !name.trim()}>{busy && <span className="spinner" />}Create workspace</button>
          <button type="button" className="btn ghost" onClick={() => sb().auth.signOut()}>Sign out</button>
        </form>
      </main>
    </div>
  );
}
