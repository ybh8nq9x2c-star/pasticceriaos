// Server Actions della pagina «Verifica cosa manca» (site-simulation.ts). Sottili: validano la forma, il resto
// lo decide la stessa azione della chat.
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import {
  reviseLinkedSimulation, saveAppSimulation, saveLinkedSimulation, startAppSimulation, type ReviseOutcome, type SaveOutcome, type StartOutcome,
} from './site-simulation';

const linkedInput = z.object({ id: z.string().uuid(), revision: z.number().int().min(0) }).strict();

export async function reviseSimulationAction(raw: { id: string; revision: number; payload: unknown }): Promise<ReviseOutcome | { outcome: 'error'; message: string }> {
  try {
    const { id, revision } = linkedInput.parse({ id: raw.id, revision: raw.revision });
    return await reviseLinkedSimulation(id, revision, raw.payload);
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}

/** La simulazione dell'app diventa una bozza sul server (prima correzione o «Continua in chat»). */
export async function startSimulationAction(raw: { payload: unknown; requestKey: string; seen: string }): Promise<StartOutcome | { outcome: 'error'; message: string }> {
  try {
    return await startAppSimulation(raw.payload, z.string().uuid().parse(raw.requestKey), z.string().max(128).parse(raw.seen));
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}

export async function saveSimulationAction(
  raw: { id: string; revision: number } | { payload: unknown; requestKey: string; seen: string },
): Promise<SaveOutcome | { outcome: 'error'; message: string }> {
  try {
    let result: SaveOutcome;
    if ('id' in raw) {
      const { id, revision } = linkedInput.parse(raw);
      result = await saveLinkedSimulation(id, revision);
    } else {
      result = await saveAppSimulation(raw.payload, z.string().uuid().parse(raw.requestKey), z.string().max(128).parse(raw.seen));
    }
    // Il piano nuovo deve comparire in Oggi e in Produzione al prossimo passaggio.
    if (result.outcome === 'applied') revalidatePath('/', 'layout');
    return result;
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}
