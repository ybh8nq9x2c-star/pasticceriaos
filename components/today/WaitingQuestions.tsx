import { AgentEntry } from '@/components/agent/AgentEntry';
import type { WebQuestionRef } from '@/modules/whatsapp/web-types';

type Question = WebQuestionRef & { question: string; channel?: string | null };

/** Anche se l'ultima domanda si chiude proprio da qui, non smontare il pannello con la risposta. */
export function WaitingQuestions({ questions, telegram }: { questions: Question[]; telegram?: string }) {
  const web = questions.filter(q => q.channel === 'web');
  const external = questions.filter(q => q.channel !== 'web');
  return (
    <section className={questions.length ? 'space-y-2 rounded-xl border border-border bg-surface-2 p-4' : 'contents'}
      data-testid={questions.length ? 'pending-questions' : undefined}>
      {questions.length > 0 && <h2 className="text-xl font-bold">In attesa di una risposta</h2>}
      <AgentEntry waiting={web} label="Rispondi sul sito" subject="Risposta all’agente" day="Da confermare" questions={[]} />
      {external.length > 0 && (
        <ul className="divide-y divide-divider">
          {external.map(q => (
            <li key={q.id} className="break-words py-2">
              <p>{q.question}</p>
              {q.channel === 'telegram' && telegram
                ? <a href={telegram} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Rispondi in Telegram</a>
                : <p className="text-sm text-ink-muted">Riprendi {q.channel === 'telegram' ? 'in Telegram' : q.channel === 'whatsapp' ? 'su WhatsApp' : 'nella chat originale'}.</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
