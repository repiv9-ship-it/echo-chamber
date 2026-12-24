import { useEffect, useRef, useState } from 'react';
import { applyLook, isHex, PALETTES, type Look } from '../lib/theme';
import { useWorkspace } from '../lib/workspace';
import { Icon } from './icons';
import { Panel } from './ui';

/** Colour theme, accent, light or dark. Every choice shows at once and is saved with the account. */
export function Appearance() {
  const ws = useWorkspace(), prefs = ws.profile?.preferences ?? {};
  const [own, setOwn] = useState(isHex(prefs.accent) ? prefs.accent : '#ff8a3d'), timer = useRef(0);
  useEffect(() => { if (isHex(prefs.accent)) setOwn(prefs.accent); }, [prefs.accent]);
  const palette = isHex(prefs.accent) ? 'own' : prefs.palette ?? 'gold', mode = prefs.theme ?? 'dark';
  const set = (patch: Look) => { applyLook({ theme: mode, palette: prefs.palette, accent: prefs.accent, ...patch }); void ws.savePrefs(patch); };
  // dragging in the colour picker sends many values: colour at once, save when it rests
  const setOwnColour = (accent: string) => { setOwn(accent); applyLook({ theme: mode, palette: prefs.palette, accent }); clearTimeout(timer.current); timer.current = window.setTimeout(() => void ws.savePrefs({ accent }), 400); };
  return (
    <div data-tour="appearance"><Panel title="Appearance" sub="saved with your account">
      <div className="stack" style={{ gap: 16 }}>
        <div className="row between wrap"><span>Mode</span>
          <div className="seg" role="group" aria-label="Mode">{([['dark', 'Dark', 'moon'], ['light', 'Light', 'sun'], ['system', 'Like this device', 'monitor']] as const).map(([m, l, i]) => <button key={m} aria-pressed={mode === m} className={mode === m ? 'active' : ''} onClick={() => set({ theme: m })}><Icon name={i} size={14} />{l}</button>)}</div></div>
        <div className="swatches" role="radiogroup" aria-label="Colour theme">
          {PALETTES.map(p => <button key={p.id} role="radio" aria-checked={palette === p.id} className={palette === p.id ? 'on' : ''} onClick={() => set({ palette: p.id, accent: null })}>
            <span className="sw-look" style={{ '--a': p.accent, '--t': p.tone } as React.CSSProperties}><i /><i /><i /></span>{p.name}</button>)}
          <label className={palette === 'own' ? 'on' : ''}><span className="sw-look" style={{ '--a': own, '--t': own } as React.CSSProperties}><i /><i /><i /></span>Your own
            <input type="color" value={own} aria-label="Your own accent colour" onClick={() => { if (palette !== 'own') setOwnColour(own); }} onChange={e => setOwnColour(e.target.value)} /></label>
        </div>
        <p className="faint small" style={{ margin: 0 }}>A colour that would be hard to read is made a little lighter or darker. Red, amber and green keep their meaning in every theme.</p>
      </div>
    </Panel></div>
  );
}
