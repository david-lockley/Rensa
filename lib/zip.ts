/** ZIP STORE writer: preserves image bytes, no compression library or remote code. */
export type ZipEntry = { name: string; bytes: Uint8Array };
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
export function createZip(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const files = entries.map(entry => ({ ...entry, nameBytes: encoder.encode(entry.name), crc: crc32(entry.bytes) }));
  const total = files.reduce((n, f) => n + 30 + f.nameBytes.length + f.bytes.length + 46 + f.nameBytes.length, 22);
  const out = new Uint8Array(total); const view = new DataView(out.buffer); let offset = 0;
  const central: { file: typeof files[number]; start: number }[] = [];
  for (const file of files) {
    const start = offset; central.push({ file, start });
    view.setUint32(offset, 0x04034b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 0x800, true);
    view.setUint16(offset + 12, 33, true); // DOS date 1980-01-01; capture time is recorded in the manifest.
    view.setUint32(offset + 14, file.crc, true); view.setUint32(offset + 18, file.bytes.length, true); view.setUint32(offset + 22, file.bytes.length, true);
    view.setUint16(offset + 26, file.nameBytes.length, true); offset += 30;
    out.set(file.nameBytes, offset); offset += file.nameBytes.length; out.set(file.bytes, offset); offset += file.bytes.length;
  }
  const centralStart = offset;
  for (const { file, start } of central) {
    view.setUint32(offset, 0x02014b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 20, true); view.setUint16(offset + 8, 0x800, true);
    view.setUint16(offset + 14, 33, true); view.setUint32(offset + 16, file.crc, true);
    view.setUint32(offset + 20, file.bytes.length, true); view.setUint32(offset + 24, file.bytes.length, true);
    view.setUint16(offset + 28, file.nameBytes.length, true); view.setUint32(offset + 42, start, true); offset += 46;
    out.set(file.nameBytes, offset); offset += file.nameBytes.length;
  }
  view.setUint32(offset, 0x06054b50, true); view.setUint16(offset + 8, files.length, true); view.setUint16(offset + 10, files.length, true);
  view.setUint32(offset + 12, offset - centralStart, true); view.setUint32(offset + 16, centralStart, true);
  return out;
}
