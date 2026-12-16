'use client';

import { useCallback, useState } from 'react';
import { Search } from 'lucide-react';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

export function ProductSearch() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <Button size="sm" variant="ghost" className="min-h-11 min-w-11 !px-2 sm:mr-2"
      aria-haspopup="dialog" aria-label="Cerca in magazzino" onClick={() => setOpen(true)}>
      <Search size={18} aria-hidden />
      <span className="hidden sm:inline">Cerca</span>
    </Button>
    {open && <Modal open onClose={close} title="Cerca in magazzino">
      <div onSubmit={close}>
        <StockSearchForm showPickupsLink={false} placeholder="Prodotto, ricetta o lotto" />
      </div>
    </Modal>}
  </>;
}
