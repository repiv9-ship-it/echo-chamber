/**
 * Device setup: the boards and parts the generated firmware supports, which pin does what, and the wiring rules.
 * One source for the setup assistant (diagrams, checks), the server (compiling) and the documentation.
 *
 * Pin orders follow the boards' own headers, seen from above with the antenna at the top and the USB plug at the bottom.
 */
export type Chip = 'esp32' | 'esp32s3' | 'esp32c3' | 'esp8266';
export interface BoardPin {
  /** what is printed on the board */
  label: string;
  /** GPIO number; absent for power and control pins */
  io?: number;
  power?: '3V3' | '5V' | 'GND';
}
export interface Board {
  id: string; name: string; chip: Chip; about: string;
  /** Arduino board name for the compiler */
  fqbn: string;
  left: BoardPin[]; right: BoardPin[];
  /** pins with a catch: still usable, with this advice */
  care: Record<number, string>;
  /** pins that must not be used, and why */
  avoid: Record<number, string>;
  inputOnly: number[]; noPullup: number[]; adc: number[];
  /** fixed hardware SPI pins (ESP8266), otherwise any pin */
  spi?: { sck: number; miso: number; mosi: number };
  usb: string; power: string;
  /** how to enter upload mode when it does not happen by itself */
  boot: string;
}

const G: BoardPin = { label: 'GND', power: 'GND' }, V3: BoardPin = { label: '3V3', power: '3V3' }, V5: BoardPin = { label: '5V', power: '5V' };
const io = (n: number, label = String(n)): BoardPin => ({ label, io: n });
const x = (label: string): BoardPin => ({ label });

export const BOARDS: readonly Board[] = [
  {
    id: 'esp32-devkit', name: 'ESP32 DevKit V1 (30 pins)', chip: 'esp32', fqbn: 'esp32:esp32:esp32',
    about: 'The common ESP32 board. Plenty of pins for every sensor here. Start with this one if you are unsure.',
    left: [x('EN'), io(36, 'VP'), io(39, 'VN'), io(34, 'D34'), io(35, 'D35'), io(32, 'D32'), io(33, 'D33'), io(25, 'D25'), io(26, 'D26'), io(27, 'D27'), io(14, 'D14'), io(12, 'D12'), io(13, 'D13'), G, { label: 'VIN', power: '5V' }],
    right: [io(23, 'D23'), io(22, 'D22'), io(1, 'TX0'), io(3, 'RX0'), io(21, 'D21'), io(19, 'D19'), io(18, 'D18'), io(5, 'D5'), io(17, 'TX2'), io(16, 'RX2'), io(4, 'D4'), io(2, 'D2'), io(15, 'D15'), G, V3],
    care: { 2: 'Has the blue LED on it and is read when the board starts.', 5: 'Read when the board starts. Fine for most parts.', 15: 'Read when the board starts. Fine for most parts.' },
    avoid: { 0: 'BOOT button', 1: 'USB serial', 3: 'USB serial', 12: 'A part that pulls this pin up stops the board from starting' },
    inputOnly: [34, 35, 36, 39], noPullup: [34, 35, 36, 39], adc: [32, 33, 34, 35, 36, 39],
    usb: 'Micro-USB or USB-C data cable. The chip next to the plug is a CP2102 or CH340; Windows installs CP2102 by itself, some CH340 boards need the CH340 driver.',
    power: 'The USB cable is enough. VIN gives 5 V from USB for parts that need it. The 3V3 pin can feed about 300 mA of sensors.',
    boot: 'Hold the BOOT button, click Upload, and let go when writing starts.'
  },
  {
    id: 'esp32-s3', name: 'ESP32-S3 DevKitC-1', chip: 'esp32s3', fqbn: 'esp32:esp32:esp32s3',
    about: 'A newer, faster ESP32 with two USB sockets.',
    left: [V3, V3, x('RST'), io(4), io(5), io(6), io(7), io(15), io(16), io(17), io(18), io(8), io(3), io(46), io(9), io(10), io(11), io(12), io(13), io(14), V5, G],
    right: [G, io(43, 'TX'), io(44, 'RX'), io(1), io(2), io(42), io(41), io(40), io(39), io(38), io(37), io(36), io(35), io(0), io(45), io(48), io(47), io(21), io(20), io(19), G, G],
    care: { 3: 'Read when the board starts. Fine for most parts.', 38: 'Has the colour LED on newer versions of the board.', 48: 'Has the colour LED on older versions of the board.' },
    avoid: { 0: 'BOOT button', 19: 'USB', 20: 'USB', 35: 'Used by the memory on many S3 modules', 36: 'Used by the memory on many S3 modules', 37: 'Used by the memory on many S3 modules', 43: 'USB serial', 44: 'USB serial', 45: 'Read when the board starts', 46: 'Read when the board starts' },
    inputOnly: [], noPullup: [], adc: [1, 2, 4, 5, 6, 7, 8, 9, 10],
    usb: 'Use the socket marked UART (not the one marked USB), so the messages of the board can be read too.',
    power: 'The USB cable is enough. The 5V pin gives 5 V from USB.',
    boot: 'Hold BOOT, press and release RST, let go of BOOT, then click Upload. Press RST once when it is done.'
  },
  {
    id: 'esp32-c3', name: 'ESP32-C3 DevKitM-1', chip: 'esp32c3', fqbn: 'esp32:esp32:esp32c3',
    about: 'Small and cheap, with fewer pins: good for one to four parts.',
    left: [G, V3, V3, io(2), io(3), G, x('RST'), G, io(0), io(1), io(10), G, V5, V5, G],
    right: [G, io(21, 'TX'), io(20, 'RX'), G, io(9), io(8), G, io(7), io(6), io(5), io(4), G, io(18), io(19), G],
    care: { 2: 'Read when the board starts. Fine for most parts.', 18: 'Also the built-in USB of the chip.', 19: 'Also the built-in USB of the chip.' },
    avoid: { 8: 'Colour LED, and read when the board starts', 9: 'BOOT button', 20: 'USB serial', 21: 'USB serial' },
    inputOnly: [], noPullup: [], adc: [0, 1, 2, 3, 4],
    usb: 'Micro-USB data cable.',
    power: 'The USB cable is enough. The 5V pin gives 5 V from USB.',
    boot: 'Hold BOOT, press and release RST, let go of BOOT, then click Upload.'
  },
  {
    id: 'nodemcu', name: 'NodeMCU (ESP8266)', chip: 'esp8266', fqbn: 'esp8266:esp8266:nodemcuv2:eesz=4M2M',
    about: 'The classic ESP8266 board. One analog input and about eight free pins.',
    left: [io(17, 'A0'), x('RSV'), x('RSV'), x('SD3'), x('SD2'), x('SD1'), x('CMD'), x('SD0'), x('CLK'), G, V3, x('EN'), x('RST'), G, { label: 'VIN', power: '5V' }],
    right: [io(16, 'D0'), io(5, 'D1'), io(4, 'D2'), io(0, 'D3'), io(2, 'D4'), V3, G, io(14, 'D5'), io(12, 'D6'), io(13, 'D7'), io(15, 'D8'), io(3, 'RX'), io(1, 'TX'), G, V3],
    care: { 0: 'The FLASH button. The board does not start while a part pulls it to GND.', 2: 'Has the blue LED on it. The board does not start while a part pulls it to GND.', 15: 'The board does not start while a part pulls it up.', 16: 'No built-in pull-up.' },
    avoid: { 1: 'USB serial', 3: 'USB serial' },
    inputOnly: [17], noPullup: [16, 17], adc: [17], spi: { sck: 14, miso: 12, mosi: 13 },
    usb: 'Micro-USB data cable. The chip is a CP2102 or CH340; some CH340 boards need the CH340 driver.',
    power: 'The USB cable is enough. VIN gives 5 V from USB on most NodeMCU boards (on some it is called VU).',
    boot: 'Hold FLASH, press and release RST, let go of FLASH, then click Upload.'
  },
  {
    id: 'd1-mini', name: 'Wemos D1 mini (ESP8266)', chip: 'esp8266', fqbn: 'esp8266:esp8266:d1_mini:eesz=4M2M',
    about: 'A very small ESP8266 board with the same chip as the NodeMCU.',
    left: [x('RST'), io(17, 'A0'), io(16, 'D0'), io(14, 'D5'), io(12, 'D6'), io(13, 'D7'), io(15, 'D8'), V3],
    right: [io(1, 'TX'), io(3, 'RX'), io(5, 'D1'), io(4, 'D2'), io(0, 'D3'), io(2, 'D4'), G, V5],
    care: { 0: 'The board does not start while a part pulls it to GND.', 2: 'Has the blue LED on it. The board does not start while a part pulls it to GND.', 15: 'The board does not start while a part pulls it up.', 16: 'No built-in pull-up.' },
    avoid: { 1: 'USB serial', 3: 'USB serial' },
    inputOnly: [17], noPullup: [16, 17], adc: [17], spi: { sck: 14, miso: 12, mosi: 13 },
    usb: 'Micro-USB or USB-C data cable. The chip is a CH340; some computers need the CH340 driver.',
    power: 'The USB cable is enough. The 5V pin gives 5 V from USB.',
    boot: 'Unplug the board, connect D3 to GND, plug it in, click Upload, then remove that wire.'
  }
] as const;
export const boardById = (id: string | null | undefined) => BOARDS.find(b => b.id === id);

/** Boards people ask about that cannot run this by themselves. */
export const UNSUPPORTED_BOARDS = [
  { name: 'Arduino Uno R3, Nano, Mega', why: 'They have no Wi-Fi, so they cannot reach the platform by themselves. Use an ESP8266 or ESP32 board instead: it is programmed the same way and costs less than a Wi-Fi shield.' },
  { name: 'Arduino Uno R4 WiFi, Nano 33 IoT', why: 'They have Wi-Fi but need a different firmware, which is not available here yet.' }
] as const;

type Need = 'in' | 'pullup' | 'io' | 'out' | 'adc' | 'sck' | 'miso' | 'mosi';
export interface PartPin { role: string; label: string; need: Need; purpose: string }
export interface Part {
  id: string; name: string; kind: 'sensor' | 'actuator'; about: string;
  metrics: string[]; pins: PartPin[];
  /** supply pin of the part; null when it has none */
  power: '3V3' | '5V' | null;
  /** its other power pins, as printed on the part */
  vcc: string; gnd: string | null;
  color: string;
  tips: string[]; mistakes: string[];
}
export const PARTS: readonly Part[] = [
  { id: 'dht22', name: 'DHT22 temperature and humidity', kind: 'sensor', about: 'Air temperature and humidity, one reading every 2 seconds.', metrics: ['temp', 'humidity'], power: '3V3', vcc: 'VCC (+)', gnd: 'GND (−)', color: '#e8eef5',
    pins: [{ role: 'data', label: 'DATA (OUT)', need: 'io', purpose: 'Carries the readings' }],
    tips: ['A bare 4-pin DHT22 also needs a 10 kΩ resistor between DATA and 3V3. Modules with 3 pins have it already.'], mistakes: ['VCC and GND swapped: the sensor gets hot and is damaged.', 'On the bare sensor, the third pin stays unconnected.'] },
  { id: 'ds18b20', name: 'DS18B20 temperature probe', kind: 'sensor', about: 'Waterproof temperature probe for pipes, racks or fridges.', metrics: ['temp'], power: '3V3', vcc: 'VCC (red)', gnd: 'GND (black)', color: '#c9ccd2',
    pins: [{ role: 'data', label: 'DATA (yellow)', need: 'io', purpose: 'Carries the readings' }],
    tips: ['Put a 4.7 kΩ resistor between DATA and 3V3. It does not work without it.'], mistakes: ['Without the resistor the reading is always −127 °C and is ignored.'] },
  { id: 'pir', name: 'PIR motion sensor (HC-SR501)', kind: 'sensor', about: 'Detects people moving. It cannot tell who.', metrics: ['motion'], power: '5V', vcc: 'VCC', gnd: 'GND', color: '#7fb98a',
    pins: [{ role: 'out', label: 'OUT', need: 'in', purpose: 'High (3.3 V) while something moves' }],
    tips: ['Give it a minute after power-on. Until then it can report motion that is not there.'], mistakes: ['Powered from 3V3 it misses people or triggers all the time.'] },
  { id: 'door', name: 'Door contact (reed switch)', kind: 'sensor', about: 'Knows whether a door or cabinet is open.', metrics: ['door'], power: null, vcc: '', gnd: 'Second wire', color: '#dcd6c8',
    pins: [{ role: 'sw', label: 'First wire', need: 'pullup', purpose: 'Connected to GND while the door is closed' }],
    tips: ['The two wires can be swapped. The magnet goes on the door, the switch on the frame, less than 1 cm apart when closed.'], mistakes: ['A "normally closed" contact works the other way round: the door shows open when it is closed.'] },
  { id: 'mq2', name: 'MQ-2 gas and smoke sensor', kind: 'sensor', about: 'Raw smoke and gas level. Not a certified detector.', metrics: ['gas'], power: '5V', vcc: 'VCC', gnd: 'GND', color: '#d98a4b',
    pins: [{ role: 'ao', label: 'AO', need: 'adc', purpose: 'A voltage that rises with the gas level' }],
    tips: ['It runs on 5 V, but the board only takes 3.3 V: put 10 kΩ between AO and the pin, and 20 kΩ between the pin and GND.', 'It gets warm: that is normal. Readings start 30 seconds after power-on and settle over a day.'], mistakes: ['AO straight on the pin can damage the board.', 'DO is only on/off. Use AO.'] },
  { id: 'leak', name: 'Water leak probe', kind: 'sensor', about: 'Detects water on the floor or under a cooling unit.', metrics: ['leak'], power: '3V3', vcc: 'VCC', gnd: 'GND', color: '#6ea8d8',
    pins: [{ role: 'do', label: 'DO', need: 'pullup', purpose: 'Low (0 V) when the probe is wet' }],
    tips: ['Turn the small screw on the module until its light goes on with a wet probe and off with a dry one.'], mistakes: ['Use DO, not AO.'] },
  { id: 'mpu6050', name: 'MPU-6050 vibration sensor', kind: 'sensor', about: 'Measures how much a rack or machine shakes.', metrics: ['vibration'], power: '3V3', vcc: 'VCC', gnd: 'GND', color: '#8f86d8',
    pins: [{ role: 'sda', label: 'SDA', need: 'io', purpose: 'Data line' }, { role: 'scl', label: 'SCL', need: 'io', purpose: 'Clock line' }],
    tips: ['Fix it firmly to the machine: a loose sensor measures itself. The other pins stay unconnected.'], mistakes: ['SDA and SCL swapped: the sensor is not found.'] },
  { id: 'rc522', name: 'RC522 badge reader', kind: 'sensor', about: 'Reads badges, for the access log of the room.', metrics: [], power: '3V3', vcc: '3.3V', gnd: 'GND', color: '#4f8fe0',
    pins: [{ role: 'ss', label: 'SDA (SS)', need: 'out', purpose: 'Selects the reader' }, { role: 'sck', label: 'SCK', need: 'sck', purpose: 'Clock' }, { role: 'mosi', label: 'MOSI', need: 'mosi', purpose: 'Data to the reader' }, { role: 'miso', label: 'MISO', need: 'miso', purpose: 'Data from the reader' }, { role: 'rst', label: 'RST', need: 'out', purpose: 'Restarts the reader' }],
    tips: ['IRQ stays unconnected. Register each badge under Access → People.'], mistakes: ['Connecting it to 5 V destroys it. Only 3V3.', 'The pin marked SDA is the select pin here, not a data line.'] },
  { id: 'relay', name: 'Relay module', kind: 'actuator', about: 'Switches a fan, a lamp or an alarm on and off from the platform.', metrics: [], power: '5V', vcc: 'VCC', gnd: 'GND', color: '#5b8def',
    pins: [{ role: 'in', label: 'IN', need: 'out', purpose: 'Turns the relay on' }],
    tips: ['Use a module, not a bare relay. If it works the wrong way round, tick "Works inverted".'], mistakes: ['Mains voltage (230 V) is dangerous. Let an electrician do that side.'] },
  { id: 'led', name: 'Indicator LED', kind: 'actuator', about: 'A light you can switch from the platform.', metrics: [], power: null, vcc: '', gnd: 'Short leg', color: '#7dd88f',
    pins: [{ role: 'in', label: 'Long leg (through 220 Ω)', need: 'out', purpose: 'Lights the LED' }],
    tips: ['Put a 220 Ω resistor between the pin and the long leg.'], mistakes: ['The other way round it stays dark, but nothing breaks.'] },
  { id: 'buzzer', name: 'Buzzer (active)', kind: 'actuator', about: 'Makes a sound when switched on from the platform.', metrics: [], power: null, vcc: '', gnd: '− leg', color: '#3b4252',
    pins: [{ role: 'in', label: '+ leg', need: 'out', purpose: 'Sounds the buzzer' }],
    tips: ['"Active" buzzers make a sound by themselves when powered.'], mistakes: ['A passive buzzer only clicks.'] }
] as const;
export const partById = (id: string) => PARTS.find(p => p.id === id);

export interface BuildPart { part: string; pins: Record<string, number>; invert?: boolean }
export interface DeviceBuild { board: string; parts: BuildPart[]; telemetryMs: number }

export const allPins = (b: Board) => [...b.left, ...b.right].filter((p): p is BoardPin & { io: number } => p.io !== undefined);
export const pinLabel = (b: Board, n: number) => { const l = allPins(b).find(p => p.io === n)?.label ?? String(n); return /^\d+$/.test(l) ? `GPIO ${l}` : l; };

/** null = fine; otherwise why this pin cannot do the job. */
export function pinProblem(b: Board, need: Need, n: number): string | null {
  if (!allPins(b).some(p => p.io === n)) return 'This board has no such pin.';
  if (b.avoid[n]) return `Reserved: ${b.avoid[n]}.`;
  if (need === 'adc') return b.adc.includes(n) ? null : 'Not an analog input.';
  if (b.chip === 'esp8266' && n === 17) return 'A0 only reads voltages.';
  if (b.spi && (need === 'sck' || need === 'miso' || need === 'mosi')) return b.spi[need] === n ? null : `Must be ${pinLabel(b, b.spi[need])} on this board.`;
  if (need !== 'in' && need !== 'miso' && b.inputOnly.includes(n)) return 'This pin can only read, not write.';
  if (need === 'pullup' && b.noPullup.includes(n)) return 'This pin has no built-in pull-up.';
  // ESP8266: these pins must be high (0, 2) or low (15) at power-on
  if (b.chip === 'esp8266' && (need === 'pullup' || need === 'in') && [0, 2, 15].includes(n)) return 'With this part the board may not start.';
  if (b.chip === 'esp8266' && need === 'io' && n === 16) return 'This pin is too limited for this part.';
  if (b.chip === 'esp8266' && need === 'out' && [0, 2].includes(n)) return 'With this part the board may not start.';
  return null;
}
export const pinChoices = (b: Board, need: Need) => [...new Set(allPins(b).filter(p => !pinProblem(b, need, p.io)).map(p => p.io))];

/** Pins in the order they are handed out: the ones without a catch first. The ESP32 list matches the reference wiring. */
const PREFER: Record<string, Partial<Record<string, number>>> = {
  'esp32-devkit': { 'dht22.data': 15, 'pir.out': 27, 'door.sw': 14, 'mq2.ao': 34, 'mpu6050.sda': 21, 'mpu6050.scl': 22, 'rc522.ss': 5, 'rc522.sck': 18, 'rc522.miso': 19, 'rc522.mosi': 23, 'rc522.rst': 4, 'led.in': 25, 'relay.in': 26, 'buzzer.in': 32, 'ds18b20.data': 13, 'leak.do': 33 },
  'esp8266': { 'mpu6050.sda': 4, 'mpu6050.scl': 5, 'rc522.ss': 15, 'rc522.rst': 16, 'led.in': 16, 'mq2.ao': 17, 'dht22.data': 4 }
};
/** Fills in the pins of the chosen parts. Pins already chosen are kept when they are allowed and free. Null: not enough pins. */
export function assignPins(board: Board, parts: { part: string; pins?: Record<string, number>; invert?: boolean }[]): { parts: BuildPart[]; missing: string[] } {
  const used = new Set<number>(), out: BuildPart[] = parts.map(p => ({ part: p.part, pins: {}, ...(p.invert ? { invert: true } : {}) }));
  type Job = { i: number; pin: PartPin; options: number[] };
  const jobs: Job[] = [];
  parts.forEach((p, i) => partById(p.part)?.pins.forEach(pin => {
    const keep = p.pins?.[pin.role];
    if (keep !== undefined && !used.has(keep) && !pinProblem(board, pin.need, keep)) { out[i].pins[pin.role] = keep; used.add(keep); }
    else jobs.push({ i, pin, options: pinChoices(board, pin.need) });
  }));
  // the pickiest first, so a door contact does not take the only analog input
  const pref = { ...PREFER[board.chip], ...PREFER[board.id] };
  const cost = (n: number) => (board.care[n] ? 10 : 0) + (board.adc.includes(n) ? 3 : 0);
  jobs.sort((a, b) => a.options.length - b.options.length);
  const missing: string[] = [];
  const solve = (k: number): boolean => {
    if (k === jobs.length) return true;
    const { i, pin, options } = jobs[k], want = pref[`${parts[i].part}.${pin.role}`];
    for (const n of [...options].sort((a, b) => (a === want ? -100 : cost(a)) - (b === want ? -100 : cost(b)) || a - b)) {
      if (used.has(n)) continue;
      used.add(n); out[i].pins[pin.role] = n;
      if (solve(k + 1)) return true;
      used.delete(n); delete out[i].pins[pin.role];
    }
    return false;
  };
  if (jobs.length > 24 || !hasMatching(jobs.map(j => j.options.filter(n => !used.has(n))))) {
    // not enough pins: say for which parts, in the order they were added
    for (const j of [...jobs].sort((a, b) => a.i - b.i)) {
      const n = j.options.find(o => !used.has(o));
      if (n === undefined) missing.push(parts[j.i].part); else { used.add(n); out[j.i].pins[j.pin.role] = n; }
    }
    return { parts: out, missing: [...new Set(missing)] };
  }
  solve(0);
  return { parts: out, missing };
}
/** Can every job get its own pin? (augmenting paths; keeps the search above from trying hopeless combinations) */
function hasMatching(options: number[][]): boolean {
  const owner = new Map<number, number>();
  const place = (j: number, seen: Set<number>): boolean => options[j].some(n => {
    if (seen.has(n)) return false;
    seen.add(n);
    const o = owner.get(n);
    if (o === undefined || place(o, seen)) { owner.set(n, j); return true; }
    return false;
  });
  return options.every((_, j) => place(j, new Set()));
}

export interface BuildCheck { level: 'error' | 'warning'; part: string; text: string }
/** Everything wrong or worth knowing about a wiring. No errors = it can be compiled. */
export function checkBuild(b: DeviceBuild): BuildCheck[] {
  const board = boardById(b.board), out: BuildCheck[] = [];
  if (!board) return [{ level: 'error', part: '', text: 'Choose a supported board.' }];
  if (!b.parts.length) out.push({ level: 'error', part: '', text: 'Add at least one sensor or output.' });
  const pinUser = new Map<number, string>(), metricUser = new Map<string, string>(), seen = new Set<string>();
  for (const p of b.parts) {
    const part = partById(p.part);
    if (!part) { out.push({ level: 'error', part: p.part, text: 'Unknown part.' }); continue; }
    if (seen.has(p.part)) { out.push({ level: 'error', part: p.part, text: `${part.name} is added twice.` }); continue; }
    seen.add(p.part);
    for (const m of part.metrics) { const o = metricUser.get(m); if (o) out.push({ level: 'error', part: p.part, text: `${part.name} and ${o} measure the same thing. Use one of them per device.` }); else metricUser.set(m, part.name); }
    for (const pin of part.pins) {
      const n = p.pins[pin.role];
      if (!Number.isInteger(n)) { out.push({ level: 'error', part: p.part, text: `${part.name}: no pin left for ${pin.label}.` }); continue; }
      const bad = pinProblem(board, pin.need, n);
      if (bad) out.push({ level: 'error', part: p.part, text: `${part.name}, ${pin.label} on ${pinLabel(board, n)}: ${bad}` });
      const o = pinUser.get(n);
      if (o) out.push({ level: 'error', part: p.part, text: `${pinLabel(board, n)} is used by both ${o} and ${part.name}.` }); else pinUser.set(n, part.name);
      if (!bad && board.care[n]) out.push({ level: 'warning', part: p.part, text: `${part.name}, ${pinLabel(board, n)}: ${board.care[n]}` });
    }
  }
  if (!(b.telemetryMs >= 2000 && b.telemetryMs <= 3_600_000)) out.push({ level: 'error', part: '', text: 'Send readings every 2 seconds to 1 hour.' });
  return out;
}
export const buildMetrics = (b: DeviceBuild) => [...new Set(b.parts.flatMap(p => partById(p.part)?.metrics ?? []))];
export const buildActuators = (parts: BuildPart[]) => parts.filter(p => partById(p.part)?.kind === 'actuator').map(p => p.part);

/** Only known boards, parts and whole pin numbers get through; anything else gives null. */
export function parseBuild(v: unknown): DeviceBuild | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.board !== 'string' || !boardById(o.board) || !Array.isArray(o.parts) || o.parts.length > 16) return null;
  const parts: BuildPart[] = [];
  for (const p of o.parts as Record<string, unknown>[]) {
    const def = p && typeof p.part === 'string' ? partById(p.part) : undefined;
    if (!def || !p.pins || typeof p.pins !== 'object') return null;
    const pins: Record<string, number> = {};
    for (const q of def.pins) { const n = (p.pins as Record<string, unknown>)[q.role]; if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 63) return null; pins[q.role] = n as number; }
    parts.push({ part: def.id, pins, ...(p.invert === true ? { invert: true } : {}) });
  }
  const telemetryMs = Math.round(Number(o.telemetryMs ?? 10_000));
  return Number.isFinite(telemetryMs) ? { board: o.board, parts, telemetryMs } : null;
}

/** `echo_build.h`: what is connected where. Numbers and fixed names only, so nothing typed by a user reaches the compiler. */
export function buildHeader(b: DeviceBuild): string {
  const board = boardById(b.board)!, lines = [
    '// echo_build.h: generated by the Echo Chamber setup assistant. Which part is on which pin. Contains no secrets.', '#pragma once', '',
    `#define ECHO_BOARD "${board.id}"          // ${board.name}`, `#define ECHO_TELEMETRY_MS ${Math.round(b.telemetryMs)}UL`, ''];
  for (const def of PARTS) {
    const p = b.parts.find(q => q.part === def.id), K = def.id.toUpperCase();
    lines.push(`#define ECHO_HAS_${K} ${p ? 1 : 0}`);
    if (!p) continue;
    for (const q of def.pins) lines.push(`#define ECHO_${K}_${q.role.toUpperCase()} ${p.pins[q.role]}   // ${def.name}: ${q.label} -> ${pinLabel(board, p.pins[q.role])}`);
    if (def.kind === 'actuator') lines.push(`#define ECHO_${K}_INVERT ${p.invert ? 1 : 0}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- device settings, written next to the program
/** Same for every device of a kind: the program has no secrets in it. These settings go to their own place in the flash. */
export interface DeviceSettings { id: string; user: string; host: string; port: number; tls: boolean; ca?: string | null; base: string; key?: string | null; pass?: string | null; ssid: string; wifi: string }
export const SETTINGS_SIZE = 4096;
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(b: Uint8Array): number { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** "ECHOCFG1", length, checksum, then name\0value\0 pairs. Read back by loadSettings() in echo-universal.ino. */
export function settingsBlob(s: DeviceSettings): Uint8Array {
  const pairs: [string, string][] = [['id', s.id], ['user', s.user], ['host', s.host], ['port', String(s.port)], ['tls', s.tls ? '1' : '0'], ['base', s.base], ['ssid', s.ssid], ['wifi', s.wifi]];
  if (s.ca) pairs.push(['ca', s.ca]);
  if (s.key) pairs.push(['key', s.key]);
  if (s.pass) pairs.push(['pass', s.pass]);
  if (pairs.some(([, v]) => v.includes('\0'))) throw new Error('Settings cannot contain a zero character.');
  const body = new TextEncoder().encode(`${pairs.map(([k, v]) => `${k}\0${v}\0`).join('')}\0`);
  if (body.length + 16 > SETTINGS_SIZE) throw new Error('These settings are too long for the board.');
  const out = new Uint8Array(SETTINGS_SIZE).fill(0xff), view = new DataView(out.buffer);
  out.set(new TextEncoder().encode('ECHOCFG1'), 0);
  view.setUint32(8, body.length, true); view.setUint32(12, crc32(body), true);
  out.set(body, 16);
  return out;
}

/** The same settings as `echo_config.h`, for people who upload with the Arduino IDE. Made in the browser: it holds the Wi-Fi password. */
export function settingsHeader(s: DeviceSettings): string {
  const c = (v: string) => `"${[...new TextEncoder().encode(v)].map(b => (b === 34 || b === 92 ? `\\${String.fromCharCode(b)}` : b >= 32 && b < 127 && b !== 63 ? String.fromCharCode(b) : `\\${b.toString(8).padStart(3, '0')}`)).join('')}"`;
  return [
    '// echo_config.h: Wi-Fi, broker and key of ONE device. Keep it secret and never share or commit it.', '#pragma once', '',
    `#define ECHO_WIFI_SSID ${c(s.ssid)}`, `#define ECHO_WIFI_PASS ${c(s.wifi)}`, '',
    `#define ECHO_DEVICE_UUID ${c(s.id)}`, `#define ECHO_MQTT_USERNAME ${c(s.user)}`, `#define ECHO_MQTT_HOST ${c(s.host)}`, `#define ECHO_MQTT_PORT ${Math.round(s.port)}`,
    `#define ECHO_MQTT_TLS ${s.tls ? 'true' : 'false'}`, `#define ECHO_TOPIC_BASE ${c(s.base)}`,
    s.key ? `#define ECHO_SIGN_KEY ${c(s.key)}` : `#define ECHO_MQTT_PASSWORD ${c(s.pass ?? '')}`, ...(s.ca ? [`#define ECHO_MQTT_CA_CERT ${c(s.ca)}`] : []), ''].join('\n');
}

// ---------------------------------------------------------------- the wires, one by one
export interface Wire { part: string; from: string; purpose: string; kind: 'power' | 'ground' | 'signal'; side: 'left' | 'right'; row: number; to: string }
/** Every wire of a build in the order to connect them: ground, power, then signals of one part after the other. */
export function wiresOf(b: { board: string; parts: BuildPart[] }): Wire[] {
  const board = boardById(b.board), out: Wire[] = [];
  if (!board) return out;
  const sides = ['left', 'right'] as const;
  for (const p of b.parts) {
    const def = partById(p.part);
    if (!def) continue;
    const signals = def.pins.flatMap((q): Wire[] => {
      for (const side of sides) { const row = board[side].findIndex(x => x.io !== undefined && x.io === p.pins[q.role]); if (row >= 0) return [{ part: def.id, from: q.label, purpose: q.purpose, kind: 'signal', side, row, to: pinLabel(board, p.pins[q.role]) }]; }
      return [];
    });
    // power from the side the part's signals are on, when that side has it
    const mine = signals.filter(x => x.side === 'left').length * 2 >= signals.length && signals.length ? 'left' : 'right';
    const mid = signals.reduce((n, x) => n + x.row, 0) / (signals.length || 1);
    const near = (power: BoardPin['power']) => sides.flatMap(side => board[side].map((x, row) => ({ side, row, x }))).filter(q => q.x.power === power).sort((a, q) => Number(a.side !== mine) - Number(q.side !== mine) || Math.abs(a.row - mid) - Math.abs(q.row - mid))[0];
    const g = def.gnd ? near('GND') : undefined, v = def.power ? near(def.power) : undefined;
    if (g) out.push({ part: def.id, from: def.gnd!, purpose: 'Ground, the way back for the current', kind: 'ground', side: g.side, row: g.row, to: g.x.label });
    if (v) out.push({ part: def.id, from: def.vcc, purpose: `Power, ${def.power === '3V3' ? '3.3 V' : '5 V'}`, kind: 'power', side: v.side, row: v.row, to: v.x.label });
    out.push(...signals);
  }
  return out;
}
