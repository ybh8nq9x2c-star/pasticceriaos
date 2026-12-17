import { ForbiddenError } from '@/lib/errors';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { ddtPrices } from './repository';
import { ddtPriceCommand, ddtPriceDocumentId, ddtPriceProposalSchema, ddtPriceResult } from './schemas';

export async function getDdtPriceProposal(documentId: string) {
  await requireOrgId();
  const proposal = ddtPriceProposalSchema.parse(await ddtPrices(ddtPriceDocumentId.parse(documentId)));
  return { ...proposal, toApply: proposal.rows.filter(row => row.status === 'apply') };
}

export type DdtPriceProposal = Awaited<ReturnType<typeof getDdtPriceProposal>>;

export async function applyDdtPrices(documentId: string, fingerprint: string, requestKey: string) {
  const { role } = await requireSession();
  if (role !== 'owner' && role !== 'baker') throw new ForbiddenError('Non puoi aggiornare i prezzi degli ingredienti.');
  const input = ddtPriceCommand.parse({ documentId, fingerprint, requestKey });
  return ddtPriceResult.parse(await ddtPrices(input.documentId, input));
}
