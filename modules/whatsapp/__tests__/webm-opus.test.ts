// Il vocale registrato dal sito (WebM/Opus in Chrome, Edge, Safari) rimesso in Ogg/Opus, il formato che il motore
// riceve da WhatsApp e Telegram. Nessuna ricodifica: stessi pacchetti, altro contenitore.
import { describe, expect, it } from 'vitest';
import { opusSeconds } from '../audio';
import { isWebm, opusPacketSamples, readWebmOpus, webmOpusToOgg } from '../webm-opus';
import { WEBM_OPUS_TONE_BASE64 } from './webm-opus.fixture';

const webm = Buffer.from(WEBM_OPUS_TONE_BASE64, 'base64');

describe('WebM/Opus → Ogg/Opus', () => {
  it('un file vero: stessi pacchetti, durata giusta, flusso Ogg completo', () => {
    expect(isWebm(webm)).toBe(true);
    const read = readWebmOpus(webm)!;
    expect(read.packets.length).toBe(151);
    expect(Buffer.from(read.head.subarray(0, 8)).toString('ascii')).toBe('OpusHead');
    const ogg = webmOpusToOgg(webm)!;
    expect(ogg.subarray(0, 4).toString('ascii')).toBe('OggS');
    // 151 pacchetti da 20 ms meno il pre-skip dichiarato nell'OpusHead.
    expect(opusSeconds(ogg)).toBeCloseTo(3.0135, 3);
    // I pacchetti sono dentro, intatti e nello stesso ordine.
    let at = 0;
    for (const packet of read.packets) {
      const found = ogg.indexOf(Buffer.from(packet), at);
      expect(found).toBeGreaterThan(-1);
      at = found + packet.length;
    }
    // Pagine con sequenza continua e ultima pagina di chiusura.
    const flags: number[] = [];
    for (let o = 0; o < ogg.length;) {
      expect(ogg.toString('ascii', o, o + 4)).toBe('OggS');
      flags.push(ogg[o + 5]);
      expect(ogg.readUInt32LE(o + 18)).toBe(flags.length - 1);
      const segments = ogg[o + 26];
      let size = 27 + segments;
      for (let i = 0; i < segments; i++) size += ogg[o + 27 + i];
      o += size;
    }
    expect(flags[0]).toBe(2);
    expect(flags.at(-1)).toBe(4);
    expect(flags.slice(1, -1).every((f) => f === 0)).toBe(true);
  });

  it('ciò che non è un vocale WebM/Opus è rifiutato, non «aggiustato»', () => {
    expect(webmOpusToOgg(Buffer.from('non un audio'))).toBeNull();
    expect(webmOpusToOgg(Buffer.alloc(0))).toBeNull();
    expect(webmOpusToOgg(webm.subarray(0, 200))).toBeNull();
    // Stesso file con il codec dichiarato diverso: non è Opus.
    const vorbis = Buffer.from(webm);
    const at = vorbis.indexOf(Buffer.from('A_OPUS', 'ascii'));
    vorbis.write('A_VORB', at, 'ascii');
    expect(webmOpusToOgg(vorbis)).toBeNull();
    // Intestazione EBML valida e poi rumore.
    expect(webmOpusToOgg(Buffer.concat([webm.subarray(0, 40), Buffer.alloc(300, 0xff)]))).toBeNull();
  });

  it('durata di un pacchetto dal suo primo byte', () => {
    expect(opusPacketSamples(Uint8Array.of(0x78))).toBe(960);     // CELT 20 ms, un frame
    expect(opusPacketSamples(Uint8Array.of(0x79))).toBe(1920);    // due frame
    expect(opusPacketSamples(Uint8Array.of(0x08))).toBe(960);     // SILK 20 ms
    expect(opusPacketSamples(Uint8Array.of(0x7b, 0x03))).toBe(2880);
    expect(opusPacketSamples(Uint8Array.of(0x7b))).toBeNull();
    expect(opusPacketSamples(Uint8Array.of())).toBeNull();
  });
});
