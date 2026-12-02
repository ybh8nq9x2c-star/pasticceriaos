// =============================================================================
// modules/whatsapp/audio.ts — durata di un vocale Ogg/Opus letta dai byte. PURO.
// Serve a rifiutare i vocali troppo lunghi PRIMA della chiamata a MiMo e a
// proporzionare il tetto di output. Stessa regola del pilota Telegram
// (RFC 7845: ultimo granule meno il pre-skip, a 48 kHz), tenuta qui per non far
// dipendere il canale dai provider AI di quel pilota.
// =============================================================================

/** Secondi del vocale, o null se i byte non sono un flusso Ogg/Opus completo. */
export function opusSeconds(audio: Buffer): number | null {
  const zero = BigInt(0);
  let offset = 0;
  let serial = 0;
  let sequence = 0;
  let preSkip = zero;
  let lastGranule = zero;
  while (offset + 27 <= audio.length) {
    if (audio.toString('ascii', offset, offset + 4) !== 'OggS' || audio[offset + 4] !== 0) return null;
    const flags = audio[offset + 5];
    const granule = audio.readBigInt64LE(offset + 6);
    const pageSerial = audio.readUInt32LE(offset + 14);
    const segmentEnd = offset + 27 + audio[offset + 26];
    if (segmentEnd > audio.length || audio.readUInt32LE(offset + 18) !== sequence) return null;
    let pageEnd = segmentEnd;
    for (let i = offset + 27; i < segmentEnd; i++) pageEnd += audio[i];
    if (pageEnd > audio.length) return null;
    if (sequence === 0) {
      if (flags !== 2 || granule !== zero || pageEnd - segmentEnd < 19 || audio.toString('ascii', segmentEnd, segmentEnd + 8) !== 'OpusHead') return null;
      preSkip = BigInt(audio.readUInt16LE(segmentEnd + 10));
      serial = pageSerial;
    } else if ((flags & 2) || serial !== pageSerial) {
      return null;
    }
    if (granule >= zero) {
      if (granule < lastGranule) return null;
      lastGranule = granule;
    }
    if (flags & 4) return pageEnd === audio.length && granule > preSkip ? Number(granule - preSkip) / 48_000 : null;
    offset = pageEnd;
    sequence++;
  }
  return null;
}
