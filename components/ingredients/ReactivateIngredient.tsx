'use client';

import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { reactivateIngredientAction } from '@/modules/catalog/reactivate-actions';

export function ReactivateIngredient({ ingredientId, name, className, onSuccess }: {
  ingredientId: string;
  name: string;
  className?: string;
  onSuccess?: (id: string) => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setError(null);
    try {
      const result = await reactivateIngredientAction(ingredientId);
      if (result.status === 'success') {
        toast(result.message ?? 'Ingrediente riattivato.', 'success');
        onSuccess?.(ingredientId);
        return true;
      }
      if (result.status === 'error') setError(result.error);
    } catch {
      setError('Non è stato possibile verificare la riattivazione. Riprova.');
    }
    return false;
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className={className}
        aria-label={`Riattiva ${name}`}
        onClick={() => { setError(null); setOpen(true); }}
      >
        Riattiva
      </Button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Riattivare «${name}»?`}
        description="L’ingrediente tornerà disponibile per ricette e ordini. La scheda manterrà i dati e lo storico."
        confirmLabel="Conferma riattivazione"
        confirmVariant="primary"
        onConfirm={confirm}
      >
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </ConfirmDialog>
    </>
  );
}
