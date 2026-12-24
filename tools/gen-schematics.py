"""Draws docs/schematics/wiring.svg and architecture.svg. Pins: firmware/echo-node/diagram.json (checked below).
Usage: python tools/gen-schematics.py"""
import json, pathlib
from xml.sax.saxutils import escape as esc

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'docs' / 'schematics'
INK, SOFT, LINE = '#14213d', '#5b6784', '#c9d1e3'
FONT = "font-family=\"'Segoe UI',Arial,sans-serif\""

def dashed(d): return f' stroke-dasharray="{d}"' if d else ''

class Svg:
    def __init__(s, w, h, title, sub):
        s.w, s.h = w, h
        s.o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" {FONT}>',
               '<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs>',
               f'<rect width="{w}" height="{h}" fill="#fff"/>']
        s.t(40, 54, title, 30, INK, 700); s.t(40, 84, sub, 17, SOFT)
        s.t(w - 40, h - 24, 'ECHO CHAMBER · Ahmed Zouaghi, Mira Brahmi', 15, SOFT, 400, 'end')
    def t(s, x, y, txt, size=16, fill=INK, weight=400, anchor='start'):
        s.o.append(f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" font-weight="{weight}" text-anchor="{anchor}">{esc(txt)}</text>')
    def r(s, x, y, w, h, fill='#fff', stroke=INK, sw=2, rx=10, dash=''):
        s.o.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{dashed(dash)}/>')
    def p(s, pts, col=INK, sw=2.5, arrow='', dash=''):
        d = 'M' + 'L'.join(f'{x} {y}' for x, y in pts)
        m = {'': '', 'end': ' marker-end="url(#a)"', 'both': ' marker-end="url(#a)" marker-start="url(#a)"'}[arrow]
        s.o.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{sw}" stroke-linejoin="round"{m}{dashed(dash)}/>')
    def dot(s, x, y, col=INK): s.o.append(f'<circle cx="{x}" cy="{y}" r="4.5" fill="{col}"/>')
    def gnd(s, x, y):
        s.p([(x, y), (x, y + 10)]); [s.p([(x - w, y + 10 + i * 6), (x + w, y + 10 + i * 6)]) for i, w in enumerate((12, 8, 4))]
    def vcc(s, x, y, name):
        col = '#c1121f' if name == '5V' else '#d9480f'
        s.p([(x, y), (x, y - 12)], col); s.p([(x - 11, y - 12), (x + 11, y - 12)], col, 3); s.t(x, y - 18, name, 14, col, 700, 'middle')
    def res(s, x, y, label, vertical=False):
        w, h = (16, 44) if vertical else (44, 16)
        s.r(x - w / 2, y - h / 2, w, h, '#fff', INK, 2, 2)
        s.t(*((x + 16, y + 5) if vertical else (x, y - 13)), label, 14, INK, 600, 'start' if vertical else 'middle')
    def save(s, name): (OUT / name).write_text('\n'.join(s.o + ['</svg>']) + '\n', encoding='utf8')

def wiring():
    d = json.loads((ROOT / 'firmware/echo-node/diagram.json').read_text(encoding='utf8'))
    wires = {frozenset(c[:2]) for c in d['connections']}
    def real(pin, part):  # the drawing must say the same as the simulation
        assert frozenset((f'esp:D{pin}', part)) in wires, f'GPIO{pin} is not wired to {part} in diagram.json'
    ohm = {p['id']: p['attrs'].get('value') for p in d['parts'] if p['type'] == 'wokwi-resistor'}
    k = lambda v: f'{int(v) // 1000} kΩ' if int(v) >= 1000 else f'{v} Ω'
    s = Svg(1600, 1130, 'Schéma de câblage : nœud ESP32', "Capteurs à gauche, affichage, badge et alarmes à droite. Les symboles portant le même nom (3V3, 5V, masse) sont reliés entre eux.")
    X0, X1 = 640, 960
    s.r(X0, 130, X1 - X0, 930, '#eef3ff', INK, 3)
    s.t(800, 560, 'ESP32', 34, INK, 700, 'middle'); s.t(800, 590, 'DevKit V1', 20, SOFT, 400, 'middle')
    s.t(800, 640, 'Wi-Fi 2,4 GHz', 16, SOFT, 400, 'middle'); s.t(800, 662, 'MQTT', 16, SOFT, 400, 'middle')
    s.vcc(740, 130, '3V3'); s.vcc(860, 130, '5V'); s.t(882, 122, '(VIN)', 13, SOFT); s.gnd(800, 1060)
    def pin(side, y, n, note=''):
        x = X0 if side == 'l' else X1; s.dot(x, y)
        s.t(x + (12 if side == 'l' else -12), y + 6, f'GPIO{n}' + (f' · {note}' if note else ''), 16, INK, 700, 'start' if side == 'l' else 'end')
    def part(x, y, w, h, name, sub, fill): s.r(x, y, w, h, fill); s.t(x + 16, y + 30, name, 20, INK, 700); s.t(x + 16, y + 53, sub, 15, SOFT)
    SENS, OUTC, RF = '#e8f7ee', '#fff4e0', '#f3ecff'
    # sensors: x 60..330
    def sensor(y, name, sub, volt, n, src, col, label, note=''):
        real(n, src); part(60, y, 270, 130, name, sub, SENS)
        if volt: s.vcc(100, y, volt)
        s.gnd(100, y + 130)
        s.t(318, y + 92, label, 15, INK, 600, 'end'); s.dot(330, y + 87); s.p([(330, y + 87), (X0, y + 87)], col); pin('l', y + 87, n, note)
    sensor(160, 'DHT22', 'Température et humidité', '3V3', 15, 'dht:SDA', '#2b9348', 'DATA')
    sensor(380, 'PIR HC-SR501', 'Détection de mouvement', '5V', 27, 'pir:OUT', '#e8590c', 'OUT')
    sensor(600, 'Contact de porte', 'Ouvert = porte ouverte', '', 14, 'door:2', '#1d4ed8', '', 'pull-up')
    y = 830; real(34, 'rA:2')
    assert {frozenset(('mq2:AOUT', 'rA:1')), frozenset(('rA:2', 'rB:1'))} <= wires
    part(60, y, 270, 130, 'MQ-2', 'Gaz et fumée', SENS); s.vcc(100, y, '5V'); s.gnd(100, y + 130)
    s.t(318, y + 92, 'AOUT', 15, INK, 600, 'end'); s.dot(330, y + 87); s.p([(330, y + 87), (X0, y + 87)], '#0f766e'); s.res(410, y + 87, k(ohm['rA']))
    s.dot(500, y + 87, '#0f766e'); s.p([(500, y + 87), (500, y + 180)], '#0f766e'); s.res(500, y + 135, k(ohm['rB']), True); s.gnd(500, y + 180)
    s.t(520, y + 184, 'pont diviseur', 14, SOFT); pin('l', y + 87, 34, 'ADC')
    # outputs: x 1270..1540
    def bus(y, h, name, sub, fill, rows, volt='3V3'):
        part(1270, y, 270, h, name, sub, fill); s.vcc(1500, y, volt); s.gnd(1500, y + h)
        for i, (n, src, lab, col) in enumerate(rows):
            real(n, src); yy = y + 82 + i * 30
            s.t(1284, yy + 5, lab, 15, INK, 600); s.dot(1270, yy); s.p([(X1, yy), (1270, yy)], col); pin('r', yy, n)
    bus(160, 130, 'OLED SSD1306', 'Écran 128×64, I²C 0x3C', OUTC, [(21, 'oled:SDA', 'SDA', '#7e22ce'), (22, 'oled:SCL', 'SCL', '#b7791f')])
    bus(375, 220, 'MFRC522', 'Lecteur de badges RFID, SPI', RF, [(5, 'rfid:SDA', 'SDA / SS', '#e8590c'), (18, 'rfid:SCK', 'SCK', '#1d4ed8'), (23, 'rfid:MOSI', 'MOSI', '#7e22ce'), (19, 'rfid:MISO', 'MISO', '#2b9348'), (4, 'rfid:RST', 'RST', '#6b7280')])
    for yy, n, rid, led, txt, col in ((690, 25, 'rG', 'ledG', 'LED verte : normal', '#2b9348'), (780, 26, 'rY', 'ledY', 'LED jaune : attention', '#d69e00'), (870, 33, 'rR', 'ledR', 'LED rouge : critique', '#c1121f')):
        real(n, f'{rid}:1'); assert frozenset((f'{rid}:2', f'{led}:A')) in wires
        s.p([(X1, yy), (1330, yy)], col); pin('r', yy, n); s.res(1120, yy, k(ohm[rid]))
        s.o.append(f'<path d="M1240 {yy-13}L1264 {yy}L1240 {yy+13}z" fill="{col}" stroke="{INK}" stroke-width="2"/>'); s.p([(1265, yy - 14), (1265, yy + 14)], INK, 3)
        s.p([(1265, yy), (1330, yy)]); s.gnd(1330, yy); s.t(1364, yy + 6, txt, 17, INK, 600)
    yy = 985; real(32, 'bz:2'); s.p([(X1, yy), (1240, yy)], '#be185d'); pin('r', yy, 32)
    s.o.append(f'<circle cx="1266" cy="{yy}" r="26" fill="{OUTC}" stroke="{INK}" stroke-width="2.5"/>'); s.t(1266, yy + 6, '♪', 20, INK, 700, 'middle')
    s.p([(1292, yy), (1330, yy)]); s.gnd(1330, yy); s.t(1364, yy + 6, "Buzzer : alarme sonore", 17, INK, 600)
    s.save('wiring.svg')

def architecture():
    s = Svg(1600, 1010, 'Architecture du système', 'Du capteur à l’écran : les mesures suivent les flèches pleines, les commandes et la configuration les flèches en pointillés.')
    B, G, O, P = '#1d4ed8', '#15803d', '#c2410c', '#7e22ce'
    def box(x, y, w, h, name, lines, fill, col):
        s.r(x, y, w, h, fill, col, 2.5, 14); s.t(x + 20, y + 36, name, 21, INK, 700)
        for i, l in enumerate(lines): s.t(x + (33 if l[0] == ' ' else 20), y + 66 + i * 26, l.strip(), 16, INK if l[0] in '• ' else SOFT)
    def num(x, y, n, col): s.o.append(f'<circle cx="{x}" cy="{y}" r="15" fill="{col}"/>'); s.t(x, y + 6, str(n), 16, '#fff', 700, 'middle')
    box(40, 130, 330, 250, '1. Objet connecté : ESP32', ['Réel ou simulé (Wokwi)', '• DHT22, PIR, porte, MQ-2', '• Lecteur de badges MFRC522', '• Écran OLED, LED, buzzer', '• Alarme locale sans réseau', '• File d’attente si coupure'], '#e8f7ee', G)
    box(620, 130, 330, 250, '2. Broker MQTT', ['HiveMQ (broker.hivemq.com)', '• echo/<espace>/<salle>/', '   <appareil>/<mesure>', '• status, events : état, badges', '• cmd, config : vers l’objet', '• Messages signés (HMAC)'], '#fff4e0', O)
    box(1200, 130, 360, 360, '3. Serveur (Node.js, Fastify)', ['Netlify en ligne, ou votre ordinateur', '• Vérifie signature et format', '• Moteur d’alertes : seuils,', '   hors ligne, variation rapide', '• Accès : badges, horaires', '• API REST avec contrôle d’accès', '• Assistant IA, rapports', '• Compilation du micrologiciel', '   (sur ordinateur seulement)'], '#e8efff', B)
    box(620, 620, 330, 270, '4. Supabase', ['PostgreSQL', '• Mesures, alertes, badges', '• Salles, appareils, plans 3D', '• Comptes et connexion', '• Sécurité par ligne (RLS) :', '   chacun ne voit que son espace', '• Temps réel vers le navigateur'], '#e7f9f3', '#0f766e')
    box(40, 620, 330, 270, '5. Application web (React)', ['Ordinateur et téléphone', '• Salle en 3D, mesures en direct', '• Alertes et incidents', '• Accès et badges', '• Assistant, rapports', '• Ajout d’un appareil par USB'], '#f3ecff', P)
    box(1200, 620, 360, 120, '6. IA : Groq', ['Analyse et questions', 'Clé gardée sur le serveur'], '#fafafa', '#64748b')
    box(1200, 770, 360, 120, '7. Notification push', ['Alerte critique sur le téléphone', 'Web Push (VAPID)'], '#fafafa', '#64748b')
    def lab(x, y, a, b='', anchor='middle', col=INK): s.t(x, y, a, 16, col, 700, anchor); b and s.t(x, y + 22, b, 14, SOFT, 400, anchor)
    s.p([(370, 210), (616, 210)], G, 3, 'end'); lab(493, 172, 'Mesures, badges', 'MQTT, Wi-Fi')
    s.p([(620, 300), (374, 300)], G, 2.5, 'end', '7 6'); lab(493, 328, 'Commandes, config')
    s.p([(950, 210), (1196, 210)], O, 3, 'end'); lab(1073, 172, 'Abonnement', 'MQTT sur TLS (8883)')
    s.p([(1200, 300), (954, 300)], O, 2.5, 'end', '7 6'); lab(1073, 328, 'Messages signés')
    s.p([(1250, 490), (1250, 555), (870, 555), (870, 616)], B, 3, 'end'); lab(1060, 540, 'Écrit mesures et alertes')
    s.p([(620, 720), (374, 720)], '#0f766e', 3, 'end'); lab(495, 682, 'Temps réel', 'WebSocket + RLS')
    s.p([(370, 810), (616, 810)], P, 2.5, 'end', '7 6'); lab(495, 838, 'Connexion, lecture')
    s.p([(200, 616), (200, 440), (1196, 440)], P, 2.5, 'both'); lab(560, 428, 'API HTTPS : ajouter un appareil, commander, demander à l’IA, rapports')
    s.p([(1470, 490), (1470, 616)], '#64748b', 2.5, 'both'); lab(1484, 560, 'HTTPS', '', 'start')
    s.p([(1560, 420), (1582, 420), (1582, 830), (1564, 830)], '#64748b', 2.5, 'end')
    s.save('architecture.svg')

OUT.mkdir(parents=True, exist_ok=True); wiring(); architecture(); print('docs/schematics: wiring.svg, architecture.svg')
