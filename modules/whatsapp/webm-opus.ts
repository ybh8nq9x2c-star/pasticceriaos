// =============================================================================
// modules/whatsapp/webm-opus.ts — un vocale WebM/Opus rimesso in Ogg/Opus. PURO.
//
// Il motore legge i vocali in Ogg/Opus (è ciò che mandano WhatsApp e Telegram: `audio.ts` ne misura la durata,
// la trascrizione li riceve così). Dal sito, Chrome, Edge e Safari recenti registrano Opus dentro WebM; Firefox
// già in Ogg. I pacchetti Opus sono gli stessi: qui cambia solo il contenitore (nessuna ricodifica, nessun
// servizio esterno). Si accetta solo ciò che serve: una traccia audio A_OPUS con il suo OpusHead, blocchi senza
// lacing. Tutto il resto è «non è un vocale leggibile» (null), mai un tentativo.
// =============================================================================

const ID = {
  ebml: 0x1a45dfa3, segment: 0x18538067, tracks: 0x1654ae6b, trackEntry: 0xae, trackNumber: 0xd7, codecId: 0x86,
  codecPrivate: 0x63a2, cluster: 0x1f43b675, simpleBlock: 0xa3, blockGroup: 0xa0, block: 0xa1,
} as const;
/** Elementi contenitore in cui si entra: la loro lunghezza può essere «sconosciuta» (registrazione in diretta). */
const MASTERS = new Set<number>([ID.segment, ID.tracks, ID.trackEntry, ID.cluster, ID.blockGroup]);
const MAX_PACKETS = 20_000; // oltre 6 minuti a 20 ms: non è un vocale

export const isWebm = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;

function vintLength(first: number): number {
  for (let n = 1; n <= 8; n++) if (first & (0x80 >> (n - 1))) return n;
  return 0;
}

/** Campioni a 48 kHz di un pacchetto Opus, dal suo primo byte (RFC 6716 §3.1). null = pacchetto non valido. */
export function opusPacketSamples(packet: Uint8Array): number | null {
  if (packet.length < 1) return null;
  const config = packet[0] >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config % 4] : config < 16 ? [480, 960][config % 2] : [120, 240, 480, 960][config % 4];
  const code = packet[0] & 3;
  const frames = code === 0 ? 1 : code < 3 ? 2 : packet.length > 1 ? packet[1] & 0x3f : 0;
  const samples = frame * frames;
  return frames > 0 && samples <= 5760 ? samples : null;
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
    table[i] = r >>> 0;
  }
  return table;
})();
function oggCrc(page: Buffer): number {
  let crc = 0;
  for (let i = 0; i < page.length; i++) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ page[i]) & 0xff]) >>> 0;
  return crc;
}

function oggPage(flags: number, granule: bigint, serial: number, sequence: number, packets: Uint8Array[]): Buffer {
  const lacing: number[] = [];
  for (const p of packets) {
    let left = p.length;
    while (left >= 255) { lacing.push(255); left -= 255; }
    lacing.push(left);
  }
  const head = Buffer.alloc(27 + lacing.length);
  head.write('OggS', 0, 'ascii');
  head[5] = flags;
  head.writeBigInt64LE(granule, 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(sequence, 18);
  head[26] = lacing.length;
  lacing.forEach((v, i) => { head[27 + i] = v; });
  const page = Buffer.concat([head, ...packets.map((p) => Buffer.from(p.buffer, p.byteOffset, p.length))]);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

/** I pacchetti Opus e l'OpusHead di un WebM con una sola traccia audio Opus. null = non è quel tipo di file. */
export function readWebmOpus(bytes: Uint8Array): { head: Uint8Array; packets: Uint8Array[] } | null {
  if (!isWebm(bytes)) return null;
  let offset = 0;
  let head: Uint8Array | null = null;
  let codec: string | null = null;
  let track: number | null = null;
  let entryTrack: number | null = null;
  const packets: Uint8Array[] = [];
  while (offset < bytes.length) {
    const idLength = vintLength(bytes[offset]);
    if (idLength === 0 || idLength > 4 || offset + idLength >= bytes.length) return null;
    let id = 0;
    for (let i = 0; i < idLength; i++) id = id * 256 + bytes[offset + i];
    offset += idLength;
    const sizeLength = vintLength(bytes[offset]);
    if (sizeLength === 0 || offset + sizeLength > bytes.length) return null;
    let size = bytes[offset] & (0xff >> sizeLength);
    let unknown = size === (0xff >> sizeLength);
    for (let i = 1; i < sizeLength; i++) { size = size * 256 + bytes[offset + i]; unknown = unknown && bytes[offset + i] === 0xff; }
    offset += sizeLength;
    if (MASTERS.has(id)) {
      if (id === ID.trackEntry) { codec = null; entryTrack = null; }
      continue; // si entra: i figli seguono subito
    }
    if (unknown || size > bytes.length - offset) return null;
    const data = bytes.subarray(offset, offset + size);
    offset += size;
    if (id === ID.trackNumber && size <= 4) {
      entryTrack = data.reduce((n, b) => n * 256 + b, 0);
      if (codec === 'A_OPUS' && track === null) track = entryTrack;
    } else if (id === ID.codecId) {
      codec = Buffer.from(data).toString('ascii');
      if (codec === 'A_OPUS' && track === null && entryTrack !== null) track = entryTrack;
    } else if (id === ID.codecPrivate) {
      if (codec === 'A_OPUS' || codec === null) head = data;
    } else if (id === ID.simpleBlock || id === ID.block) {
      const numberLength = vintLength(data[0] ?? 0);
      if (numberLength !== 1 || data.length < 5) return null;
      const number = data[0] & 0x7f;
      if (track !== null && number !== track) continue;
      if (data[3] & 0x06) return null; // lacing: un registratore di vocali non lo usa
      packets.push(data.subarray(4));
      if (packets.length > MAX_PACKETS) return null;
    }
  }
  if (!head || head.length < 19 || Buffer.from(head.subarray(0, 8)).toString('ascii') !== 'OpusHead' || track === null || packets.length === 0) return null;
  return { head, packets };
}

/**
 * Lo stesso vocale in Ogg/Opus (RFC 7845): OpusHead, OpusTags vuoto, poi i pacchetti con la posizione in campioni.
 * null = non è un WebM con una traccia Opus leggibile.
 */
export function webmOpusToOgg(bytes: Uint8Array): Buffer | null {
  const read = readWebmOpus(bytes);
  if (!read) return null;
  const serial = 0x42_4f_53_01;
  const vendor = Buffer.from('BakeryOS', 'ascii');
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write('OpusTags', 0, 'ascii');
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  const pages: Buffer[] = [oggPage(2, BigInt(0), serial, 0, [read.head]), oggPage(0, BigInt(0), serial, 1, [tags])];
  let granule = BigInt(0);
  let sequence = 2;
  let batch: Uint8Array[] = [];
  let segments = 0;
  const flush = (last: boolean) => {
    if (batch.length === 0) return;
    pages.push(oggPage(last ? 4 : 0, granule, serial, sequence++, batch));
    batch = [];
    segments = 0;
  };
  for (let i = 0; i < read.packets.length; i++) {
    const packet = read.packets[i];
    const samples = opusPacketSamples(packet);
    if (samples === null) return null;
    const needs = Math.floor(packet.length / 255) + 1;
    if (needs > 255) return null;
    if (segments + needs > 255 || batch.length >= 50) flush(false);
    batch.push(packet);
    segments += needs;
    granule += BigInt(samples);
    if (i === read.packets.length - 1) flush(true);
  }
  return Buffer.concat(pages);
}
