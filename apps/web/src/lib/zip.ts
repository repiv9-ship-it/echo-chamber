import { crc32 } from '@echo/shared';

/** A ZIP of a few small text files (stored, not compressed). */
export function zip(files: { name: string; content: string }[]): Blob {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], dir: Uint8Array[] = [];
  let at = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.content), crc = crc32(data);
    const head = (central: boolean) => {
      const b = new Uint8Array((central ? 46 : 30) + name.length), v = new DataView(b.buffer), o = central ? 2 : 0;
      v.setUint32(0, central ? 0x02014b50 : 0x04034b50, true); if (central) v.setUint16(4, 20, true);
      v.setUint16(4 + o, 20, true); v.setUint16(6 + o, 0x0800, true); v.setUint16(12 + o, 0x5a21, true);            // UTF-8 names; a fixed, valid date
      v.setUint32(14 + o, crc, true); v.setUint32(18 + o, data.length, true); v.setUint32(22 + o, data.length, true); v.setUint16(26 + o, name.length, true);
      if (central) v.setUint32(42, at, true);
      b.set(name, central ? 46 : 30);
      return b;
    };
    dir.push(head(true));
    const local = head(false);
    parts.push(local, data); at += local.length + data.length;
  }
  const size = dir.reduce((n, d) => n + d.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}
