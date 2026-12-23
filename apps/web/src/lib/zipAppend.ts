/** Adds files to a zip without unpacking it (B-138: the page adds the board pictures to the zip the
 *  server made). Stored, not compressed: PNG and JPEG already are. Plain zip only (no zip64). */

export interface ZipFileToAdd {
  name: string;
  data: Blob;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const END = 22; // the closing record of a zip without a comment
const TOO_BIG = "the export is too large for one zip";

export async function appendToZip(zip: Blob, files: ZipFileToAdd[]): Promise<Blob> {
  const tail = new DataView(await zip.slice(zip.size - END).arrayBuffer());
  if (tail.getUint32(0, true) !== 0x06054b50) throw new Error("the server did not send a zip");
  const count = tail.getUint16(10, true);
  const listSize = tail.getUint32(12, true);
  const listAt = tail.getUint32(16, true);
  if (count === 0xffff || listAt === 0xffffffff || count + files.length >= 0xffff) throw new Error(TOO_BIG);
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const added: BlobPart[] = [];
  const list: BlobPart[] = [];
  let at = listAt;
  let listAdded = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.name);
    const data = new Uint8Array(await file.data.arrayBuffer());
    const crc = crc32(data);
    // the fields that the local header and the list entry share
    const common = (view: DataView, from: number) => {
      view.setUint16(from, 20, true);
      view.setUint16(from + 2, 0x0800, true); // the name is UTF-8
      view.setUint16(from + 4, 0, true); // stored
      view.setUint16(from + 6, time, true);
      view.setUint16(from + 8, day, true);
      view.setUint32(from + 10, crc, true);
      view.setUint32(from + 14, data.length, true);
      view.setUint32(from + 18, data.length, true);
      view.setUint16(from + 22, name.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    common(entry, 6);
    entry.setUint32(42, at, true);
    added.push(local.buffer, name, file.data);
    list.push(entry.buffer, name);
    at += 30 + name.length + data.length;
    listAdded += 46 + name.length;
  }
  if (at + listSize + listAdded >= 0xffffffff) throw new Error(TOO_BIG);
  const end = new DataView(new ArrayBuffer(END));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count + files.length, true);
  end.setUint16(10, count + files.length, true);
  end.setUint32(12, listSize + listAdded, true);
  end.setUint32(16, at, true);
  return new Blob([zip.slice(0, listAt), ...added, zip.slice(listAt, listAt + listSize), ...list, end.buffer], { type: "application/zip" });
}
