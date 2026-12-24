import { useState } from 'react';
import { api } from '../lib/api';
import { useAsync } from '../lib/workspace';
import { Icon } from './icons';
import { CopyButton, download, ErrorBox, Loading, Panel } from './ui';

interface Sketch { filename: string; content: string; topicBase: string; accepted: boolean; files?: { name: string; content: string }[] }

const ABOUT: Record<string, string> = {
  'libraries.txt': 'libraries to install (Wokwi reads it as is)',
  'diagram.json': 'Wokwi wiring: ESP32, DHT22, door switch, PIR, MQ-2, OLED, MFRC522 badge reader'
};

/** The Echo sketch customized with this device's ID and topics, plus its companion files. */
export function DeviceSketch({ deviceId, topicBase, primary = false }: { deviceId: string; topicBase: string; primary?: boolean }) {
  const sk = useAsync(() => api<Sketch>(`/api/devices/${deviceId}/sketch`), [deviceId, topicBase]);
  const [open, setOpen] = useState(false);
  const files = sk.data?.files ?? (sk.data ? [{ name: sk.data.filename, content: sk.data.content }] : []);
  const downloadAll = () => files.forEach((f, i) => setTimeout(() => download(f.name, f.content), i * 250));
  return (
    <Panel title="Device code" sub="the same sketch for every device, with this device's topics"
      actions={sk.data && <><CopyButton text={sk.data.content} /><button className="btn sm primary" onClick={() => download(sk.data!.filename, sk.data!.content)}><Icon name="download" size={14} />Download {sk.data.filename}</button></>}>
      {sk.error ? <ErrorBox error={sk.error} retry={sk.reload} /> : !sk.data ? <Loading /> : (
        <div className="stack">
          {primary && (
            <div className="code-promise">
              <Icon name="check" size={22} />
              <div><strong>Your code is ready.</strong> Download the files, open the <code>.ino</code> in the Arduino IDE (or paste the three files into a Wokwi ESP32 project) and flash. The Wi-Fi name and password are at the top of the sketch.</div>
            </div>
          )}
          <ul className="file-list">
            {files.map(f => (
              <li key={f.name}>
                <Icon name="report" size={16} />
                <div style={{ flex: 1, minWidth: 0 }}><code>{f.name}</code><div className="faint small">{f.name.endsWith('.ino') ? <>publishes to <span className="topic">{sk.data!.topicBase}/telemetry</span>, /events, /status</> : ABOUT[f.name]}</div></div>
                <button className="btn sm" onClick={() => download(f.name, f.content)}><Icon name="download" size={14} />Download</button>
              </li>
            ))}
          </ul>
          {files.length > 1 && <button className="btn primary" style={{ alignSelf: 'flex-start' }} onClick={downloadAll}><Icon name="download" size={14} />Download all {files.length} files</button>}
          {sk.data.accepted
            ? <div className="notice warn small"><Icon name="alert" size={14} /><div>Test mode: the server accepts these unsigned messages. Anyone who sees this topic on the public broker could send fake readings for this device.</div></div>
            : <div className="notice small"><Icon name="shield" size={14} /><div>The server currently accepts only signed messages, so this sketch will be ignored. Set <code>MQTT_MODE=hivemq</code> and <code>MQTT_ACCEPT_UNSIGNED=true</code> in the server <code>.env</code> to use it, or flash the signed firmware.</div></div>}
          <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(o => !o)}><Icon name="chevron" size={12} className={open ? 'rot90' : ''} />{open ? 'Hide code' : 'Show code'}</button>
          {open && <pre className="code" style={{ maxHeight: 420 }}>{sk.data.content}</pre>}
        </div>
      )}
    </Panel>
  );
}
