'use client';

import { useEffect, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Copy, Printer, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { button, field } from './presentation';

// Solo il riepilogo passato dalla pagina viene esposto alla finestra di stampa.
// Contatti privati, foto, costi e incassi restano fuori dal documento cliente.
export function PrintSheet({ children, label }: { children: React.ReactNode; label: string }) {
  const [printing, setPrinting] = useState(false);
  const [failed, setFailed] = useState(false);

  // Anche con Ctrl+P o dal menu del browser escludi la schermata privata.
  useEffect(() => {
    const prepare = () => flushSync(() => setPrinting(true));
    const reset = () => setPrinting(false);
    window.addEventListener('beforeprint', prepare);
    window.addEventListener('afterprint', reset);
    return () => {
      window.removeEventListener('beforeprint', prepare);
      window.removeEventListener('afterprint', reset);
    };
  }, []);

  function print() {
    setFailed(false);
    try {
      flushSync(() => setPrinting(true));
      window.print();
    } catch {
      setFailed(true);
    } finally {
      setPrinting(false);
    }
  }

  return <>
    <Button className={button} variant="secondary" onClick={print}>
      <Printer size={18} aria-hidden="true" /> {label}
    </Button>
    {failed && <p role="alert" className="text-danger">Stampa non disponibile. Riprova dal browser.</p>}
    {printing && createPortal(
      <article aria-label={label} data-testid="customer-print" className="customer-print hidden space-y-5 [overflow-wrap:anywhere]">
        <style media="print">{`
          @page { margin: 16mm; }
          html, body { color-scheme: light; background: white !important; color: black !important; overflow: visible !important; height: auto !important; }
          body > :not(.customer-print) { display: none !important; }
          body > .customer-print { display: block; font-size: 11pt; line-height: 1.4; font-variant-numeric: tabular-nums; }
          .customer-print header, .customer-print h1 { break-after: avoid-page; }
          .customer-print header, .customer-print li { break-inside: avoid-page; }
          .customer-print p { orphans: 3; widows: 3; }
        `}</style>
        {children}
      </article>, document.body,
    )}
  </>;
}

export function ShareQuote({ text }: { text: string }) {
  const [show, setShow] = useState(false);
  const [feedback, setFeedback] = useState('');

  async function share() {
    try {
      await navigator.share({ title: 'Preventivo', text });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setFeedback('Copia il testo e invialo al cliente.');
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('Testo copiato.');
    } catch {
      setFeedback('Seleziona il testo del preventivo e copialo.');
    }
  }

  return <>
    <Button className={button} variant="secondary" onClick={() => { setShow(true); setFeedback(''); }}>
      <Share2 size={18} aria-hidden="true" /> Condividi
    </Button>
    <Modal open={show} onClose={() => setShow(false)} title="Condividi preventivo">
      <p className="mb-3 text-sm text-ink-muted">Controlla il testo prima di inviarlo al cliente.</p>
      <textarea className={field} readOnly aria-label="Testo da condividere" rows={10} value={text} onFocus={e => e.target.select()} />
      <div className="mt-4 flex flex-wrap gap-2">
        <Button className={button} onClick={copy}><Copy size={18} aria-hidden="true" /> Copia testo</Button>
        {show && typeof navigator.share === 'function' && <Button className={button} variant="secondary" onClick={share}>
          <Share2 size={18} aria-hidden="true" /> Scegli app
        </Button>}
      </div>
      {feedback && <p role="status" className="mt-2 text-sm">{feedback}</p>}
    </Modal>
  </>;
}
