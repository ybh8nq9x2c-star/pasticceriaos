import { describe, expect, it, vi } from 'vitest';
import { opusDuration, transcribeVoice } from '../transcribe';

function page(packet: Buffer, granule: number, flag: number, sequence: number) {
  const ogg = Buffer.alloc(28);
  ogg.write('OggS');
  ogg[5] = flag;
  ogg.writeBigInt64LE(BigInt(granule), 6);
  ogg.writeUInt32LE(42, 14);
  ogg.writeUInt32LE(sequence, 18);
  ogg[26] = 1;
  ogg[27] = packet.length;
  return Buffer.concat([ogg, packet]);
}

function audio(duration: number) {
  const head = Buffer.alloc(19);
  head.write('OpusHead');
  head[8] = 1;
  head[9] = 1;
  head.writeUInt16LE(312, 10);
  return Buffer.concat([
    page(head, 0, 2, 0),
    page(Buffer.from('OpusTags'), 0, 0, 1),
    page(Buffer.from([0xf8, 0xff, 0xfe]), 312 + duration * 48_000, 4, 2),
  ]);
}

describe('M1T · ASR in memoria', () => {
  it('rileva la durata nel contenitore e accetta 90 s, ma non il campione successivo', async () => {
    const recognize = vi.fn().mockResolvedValue('Una Sacher per domani');
    expect(opusDuration(audio(90))).toBe(90);
    expect(await transcribeVoice(async () => audio(90), recognize, true)).toEqual({
      kind: 'text', text: 'Una Sacher per domani',
    });
    expect(await transcribeVoice(async () => audio(90 + 1 / 48_000), recognize, true)).toEqual({ kind: 'too_long' });
    expect(recognize).toHaveBeenCalledTimes(1);
  });

  it('rifiuta formati estranei e contenitori troncati, senza ASR', async () => {
    const recognize = vi.fn();
    expect(await transcribeVoice(async () => Buffer.from('not ogg'), recognize, true)).toEqual({ kind: 'invalid' });
    expect(await transcribeVoice(async () => audio(1).subarray(0, -1), recognize, true)).toEqual({ kind: 'invalid' });
    expect(recognize).not.toHaveBeenCalled();
  });

  it('chiave assente, errore di rete o frammento inudibile non generano una proposta', async () => {
    const download = vi.fn().mockResolvedValue(audio(1));
    const recognize = vi.fn().mockRejectedValueOnce(new Error('ASR')).mockResolvedValue('Una [inaudibile] per domani');
    expect(await transcribeVoice(download, recognize, false)).toEqual({ kind: 'unavailable' });
    expect(download).not.toHaveBeenCalled();
    expect(await transcribeVoice(download, recognize, true)).toEqual({ kind: 'unavailable' });
    expect(await transcribeVoice(download, recognize, true)).toEqual({ kind: 'unclear', text: 'Una [inaudibile] per domani' });
  });
});
