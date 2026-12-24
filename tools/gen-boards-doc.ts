/** Writes docs/BOARDS.md from the same board and part data the setup assistant uses. Run again after changing packages/shared/src/boards.ts. */
import { writeFileSync } from 'node:fs';
import { assignPins, BOARDS, PARTS, pinLabel, UNSUPPORTED_BOARDS, wiresOf } from '../packages/shared/src/boards.ts';

const out: string[] = [`# Boards and wiring

This file is generated (\`node --import tsx tools/gen-boards-doc.ts\`). The easiest way is **Devices → Add device** in the app: it
shows the same wiring as a picture, for the exact parts you choose, and makes the program for you.

## The steps, for every board

1. **Unplug the USB cable** before you connect or move a wire.
2. Connect the wires of one part: ground first, then power, then the signal wires. Compare the names printed on both ends.
3. Plug the board into the computer with a USB **data** cable. Many charging cables carry no data: the board lights up, but the computer does not see it.
4. In the setup assistant, choose the board and press **Upload**. This needs Chrome or Edge on a computer, and the app opened over https or on localhost.
   Firefox, Safari and phones cannot reach USB boards. There, download the ready project in the assistant and upload it with the Arduino IDE.
5. The last step of the assistant waits for the first readings and tells you what is missing if they do not come.

The Wi-Fi must be 2.4 GHz. These boards cannot see 5 GHz networks.`];

for (const b of BOARDS) {
  const list = (o: Record<number, string>) => Object.entries(o).map(([n, why]) => `| ${pinLabel(b, Number(n))} | ${why} |`).join('\n');
  out.push(`## ${b.name}\n\n${b.about}\n\n- **USB:** ${b.usb}\n- **Power:** ${b.power}\n- **If the upload does not start:** ${b.boot}\n- **Name in the Arduino IDE:** \`${b.fqbn}\``);
  out.push(`### Wiring, one part at a time\n\nThese are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.\n\n| Part | Wires (part → board) |\n|---|---|\n${PARTS.map(p => {
    const a = assignPins(b, [{ part: p.id }]);
    return `| ${p.name} | ${a.missing.length ? 'Not possible on this board' : wiresOf({ board: b.id, parts: a.parts }).map(w => `${w.from} → **${w.to}**`).join('<br>')} |`;
  }).join('\n')}`);
  out.push(`### Pins to be careful with\n\n| Pin | Why |\n|---|---|\n${list(b.care)}\n\nLeave these free:\n\n| Pin | Why |\n|---|---|\n${list(b.avoid)}`);
}
out.push(`## Parts\n\n${PARTS.map(p => `### ${p.name}\n\n${p.about}\n\n${p.tips.map(t => `- ${t}`).join('\n')}\n\nCommon mistakes:\n\n${p.mistakes.map(t => `- ${t}`).join('\n')}`).join('\n\n')}`);
out.push(`## Boards that do not work\n\n${UNSUPPORTED_BOARDS.map(u => `- **${u.name}.** ${u.why}`).join('\n')}`);
out.push(`## When it does not work

| What you see | What to do |
|---|---|
| The board is not in the list | Try another USB cable, then another socket. On Windows, install the driver of the chip next to the plug (CP210x or CH340). |
| "The port is busy" | Close the Arduino IDE's serial monitor and other programs that use the board. |
| The upload does not start | Put the board in upload mode by hand (see the board above) and press Upload again. |
| Uploaded, but no sign of life | Read the messages of the board in the last step. "Wi-Fi" there means a wrong name or password, or a 5 GHz network. |
| Online, but a reading is missing | Check the signal wire of that part, and the resistor when the part needs one. |
| Messages are refused | The key was replaced after the upload. Upload again from the assistant. |`);
writeFileSync(new URL('../docs/BOARDS.md', import.meta.url), out.join('\n\n') + '\n');
console.log('wrote docs/BOARDS.md');
