import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useWorkspace } from '../lib/workspace';
import { Icon } from './icons';
import { useTour } from './Tour';

/** Short help for each screen, in the order the path is matched. */
const HELP: { id: string; path: RegExp; title: string; points: string[]; more?: [string, string] }[] = [
  { id: 'home', path: /^\/$/, title: 'Overview', points: ['The line under the greeting says whether something needs you.', 'Choose a room card to see it in 3D with its live devices.', 'A coloured outline in 3D marks what is at risk.'] },
  { id: 'infra', path: /^\/infrastructure/, title: 'Buildings and rooms', points: ['A building groups rooms. A room has a size in metres.', 'Open a room to build it in 3D, by hand or from photos.', 'The identifier of a room is part of the address its devices send to.'] },
  { id: 'room', path: /^\/rooms\//, title: 'A room', points: ['Drag to turn the view, scroll or pinch to zoom.', 'Edit layout: move furniture, walls and areas. Nothing is saved until you press Save.', 'From photos: take 3 to 5 pictures from the corners, with the floor visible.', 'Sizes from photos are estimates. Measure one wall to make everything more exact.'] },
  { id: 'setup', path: /^\/devices\/(setup|[^/]+\/setup)/, title: 'Setup assistant', points: ['Unplug the USB cable while you connect wires.', 'Connect GND first, then power, then the signal wires.', 'Uploading needs Chrome or Edge on a computer. For other browsers there is a download for the Arduino IDE.', 'The key and the Wi-Fi password go onto the board and are not kept.'] },
  { id: 'device', path: /^\/devices\/./, title: 'A device', points: ['Thresholds: when a reading becomes a warning or critical.', 'MQTT: the address the device sends to, and its key.', 'Events: when it connected, went silent, or reported a fault.'], more: ['/devices', 'All devices'] },
  { id: 'devices', path: /^\/devices/, title: 'Devices', points: ['Online: a message arrived recently. Offline: it has been silent too long.', 'Add device opens the assistant with wiring and upload.', 'A device without a room does not appear in any 3D view.'] },
  { id: 'monitor', path: /^\/monitoring/, title: 'Live monitoring', points: ['The bar under each value shows where it lies between its limits.', 'Readings appear a second or two after the device sends them.'] },
  { id: 'incidents', path: /^\/incidents/, title: 'Alerts', points: ['Acknowledge: you are on it. Resolve: it is done, with a note.', 'When a reading is back to normal, its alert closes by itself.', 'People shown on an alert were near it. That does not mean they caused it.'] },
  { id: 'access', path: /^\/access/, title: 'Access and security', points: ['The first scan of a badge means entering, the next one leaving.', 'In a restricted room only people with permission are let in; other scans are recorded as refused.', 'Investigations open by themselves when things happen close together. You decide what they mean.'] },
  { id: 'assistant', path: /^\/assistant/, title: 'AI assistant', points: ['It reads the data of this workspace only.', 'It says what was measured and what is a guess. Check before you act.'] },
  { id: 'reports', path: /^\/reports/, title: 'Reports', points: ['A report covers a period and uses stored readings and alerts.'] },
  { id: 'settings', path: /^\/settings/, title: 'Settings', points: ['Appearance is saved with your account.', 'Phone alerts are turned on per phone or browser.', 'The activity log shows who changed what.'] }
];

export function HelpButton() {
  const ws = useWorkspace(), tour = useTour(), loc = useLocation(), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  const h = HELP.find(x => x.path.test(loc.pathname)), seen = ws.profile?.preferences?.seen ?? [];
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', away);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  if (!h) return null;
  const toggle = () => { if (!open && !seen.includes(h.id)) void ws.savePrefs({ seen: [...seen, h.id] }); setOpen(!open); };
  const { place, steps } = tour;
  return (
    <div className="help" ref={box}>
      <button className={`btn ghost icon round ${seen.includes(h.id) ? '' : 'fresh'}`} aria-label="Help for this page" aria-expanded={open} onClick={toggle}><Icon name="help" size={18} /></button>
      {open && <div className="help-pop" role="dialog" aria-label={`Help: ${h.title}`}>
        <h2>{h.title}</h2><ul className="plain">{h.points.map(p => <li key={p}>{p}</li>)}</ul>
        {h.more && <Link to={h.more[0]} className="small">{h.more[1]}</Link>}
        <div className="help-foot">{!place.finished && place.seen > 0
          ? <><button className="btn sm primary" onClick={() => { setOpen(false); tour.start(place.next); }}>Continue the tour ({place.seen} of {steps.length})</button><button className="btn sm ghost" onClick={() => { setOpen(false); tour.start(0); }}>From the start</button></>
          : <button className="btn sm" onClick={() => { setOpen(false); tour.start(0); }}><Icon name="spark" size={14} />{place.finished ? 'Take the tour again' : 'Take the guided tour'}</button>}</div>
      </div>}
    </div>
  );
}
