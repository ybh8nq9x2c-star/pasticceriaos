// Server Action dell'ingresso contestuale (site-agent.ts). Sottile: la domanda è predefinita e la risposta è
// una consultazione del registro con la sessione del sito.
'use server';

import { getErrorMessage } from '@/lib/errors';
import { askAgent } from './site-agent';
import type { AgentAsk, AgentReply } from './site-agent-types';

export async function askAgentAction(ask: AgentAsk): Promise<AgentReply | { error: string }> {
  try {
    return await askAgent(ask);
  } catch (error) {
    return { error: getErrorMessage(error) };
  }
}
