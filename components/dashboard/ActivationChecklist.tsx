'use client';

// =============================================================================
// <ActivationChecklist> — giorno-1 (P0-E, V6). Il sistema nuovo sembra calmo ma
// è vuoto: questa card dice COSA caricare e COSA si sblocca. Collassabile,
// sparisce da sola quando la traccia scelta è completa. Niente tour, niente popup.
//
// V6: prima si sceglie UNA traccia (prima ricetta / prima consegna / primo
// piano). Il progresso conta solo i passi di quella traccia; la cassa resta
// facoltativa. La scelta vive su questo dispositivo (localStorage): se il
// browser non la conserva, la card ripropone la scelta, senza perdere dati.
// =============================================================================

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, ChevronDown, Rocket } from 'lucide-react';
import {
  ACTIVATION_TRACKS,
  activationTrackStorageKey,
  parseActivationTrack,
  shouldShowActivation,
  type ActivationTask,
  type ActivationTrack,
  type ActivationTrackView,
} from '@/lib/activation';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { SectionSource } from '@/lib/source-status';

function readTrack(orgId: string): ActivationTrack | null {
  try {
    return parseActivationTrack(window.localStorage.getItem(activationTrackStorageKey(orgId)));
  } catch {
    return null;
  }
}
function writeTrack(orgId: string, track: ActivationTrack | null) {
  try {
    const key = activationTrackStorageKey(orgId);
    if (track) window.localStorage.setItem(key, track);
    else window.localStorage.removeItem(key);
  } catch {
    /* storage non disponibile: la scelta vale solo per questa visita */
  }
}

const choiceClass =
  'inline-flex items-center min-h-[44px] px-3 rounded-xl border border-border text-sm font-semibold text-ink hover:bg-surface-offset';

export function ActivationChecklist({
  orgId,
  tracks,
  source,
}: {
  orgId: string;
  tracks: Record<ActivationTrack, ActivationTrackView>;
  /** P8 round 2: attivazione + cassa + configurazione della cassa, sempre dichiarate. */
  source: SectionSource;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [track, setTrack] = useState<ActivationTrack | null>(null);

  useEffect(() => {
    setTrack(readTrack(orgId));
    setHydrated(true);
  }, [orgId]);

  function choose(next: ActivationTrack | null) {
    writeTrack(orgId, next);
    setTrack(next);
  }

  // Prima dell'idratazione non sappiamo la traccia: niente card «sbagliata» per un attimo.
  if (!hydrated || !shouldShowActivation(tracks, track)) return null;

  const stamp = <SourceStamp source={source} retryHref="/dashboard" section="attivazione" className="border-t border-divider px-5 py-2" />;
  if (!track) return <TrackChooser tracks={tracks} onChoose={choose} stamp={stamp} />;

  const view = tracks[track];
  const next = view.tasks.find((t) => !t.done && !t.optional) ?? view.tasks.find((t) => !t.done);

  return (
    <details
      className="group rounded-2xl border border-border bg-surface-2 overflow-hidden"
      data-testid="activation-checklist"
      data-track={track}
      open={view.pct < 100}
    >
      <summary className="flex items-center gap-3 px-5 py-3.5 cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden min-h-[56px]">
        <span className="w-8 h-8 rounded-full bg-primary-light flex items-center justify-center shrink-0">
          <Rocket className="size-4 text-primary" aria-hidden="true" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-ink">
            {view.label} — {view.done} di {view.total} passi
          </span>
          <span className="block text-xs text-ink-muted truncate">
            Traguardo: {view.goal}
            {next && ` · Prossimo passo: ${next.title}`}
          </span>
        </span>
        <span className="w-24 h-1.5 rounded-full bg-surface-offset overflow-hidden shrink-0" aria-hidden="true">
          <span className="block h-full bg-primary rounded-full" style={{ width: `${view.pct}%` }} />
        </span>
        <ChevronDown size={16} aria-hidden="true" className="text-ink-faint transition-transform group-open:rotate-180 shrink-0" />
      </summary>
      <ul className="divide-y divide-divider border-t border-divider">
        {view.tasks.map((t) => (
          <TaskRow key={t.key} task={t} />
        ))}
      </ul>
      <div className="border-t border-divider px-5 py-2.5 flex justify-end">
        <button
          type="button"
          onClick={() => choose(null)}
          className="min-h-[44px] px-2 text-xs font-semibold text-ink-muted hover:text-ink"
          data-testid="activation-change-track"
        >
          Cambia percorso
        </button>
      </div>
      {stamp}
    </details>
  );
}

function TrackChooser({
  tracks,
  onChoose,
  stamp,
}: {
  tracks: Record<ActivationTrack, ActivationTrackView>;
  onChoose: (t: ActivationTrack) => void;
  stamp: ReactNode;
}) {
  return (
    <section
      className="rounded-2xl border border-border bg-surface-2 overflow-hidden"
      data-testid="activation-checklist"
      data-track=""
      aria-labelledby="activation-chooser-title"
    >
      <div className="flex items-center gap-3 px-5 py-3.5">
        <span className="w-8 h-8 rounded-full bg-primary-light flex items-center justify-center shrink-0">
          <Rocket className="size-4 text-primary" aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span id="activation-chooser-title" className="block text-sm font-bold text-ink">
            Attiva la tua pasticceria — da dove parti?
          </span>
          <span className="block text-xs text-ink-muted">
            Scegli un percorso: contiamo solo i suoi passi. La cassa è facoltativa.
          </span>
        </span>
      </div>
      <ul className="divide-y divide-divider border-t border-divider">
        {ACTIVATION_TRACKS.map((key) => {
          const v = tracks[key];
          const first = v.tasks.find((t) => !t.done && !t.optional);
          const recipeChoices = key === 'recipe' ? v.tasks.find((t) => t.key === 'recipes' && !t.done)?.choices : undefined;
          return (
            <li key={key} className="px-5 py-3" data-testid={`activation-track-${key}`}>
              <p className="text-sm font-semibold text-ink">
                {v.label}
                <span className="ml-1.5 text-xs font-normal text-ink-muted">· {v.done} di {v.total} passi</span>
              </p>
              <p className="text-xs text-ink-muted mt-0.5">{v.goal}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {recipeChoices ? (
                  // Prima ricetta: la scelta del percorso È il primo gesto (T10 ≤5).
                  recipeChoices.map((c) => (
                    <Link key={c.href} href={c.href} onClick={() => onChoose(key)} className={choiceClass}>
                      {c.label} →
                    </Link>
                  ))
                ) : (
                  <Link href={first?.href ?? '/dashboard'} onClick={() => onChoose(key)} className={choiceClass}>
                    {first ? `${first.title} →` : 'Inizia →'}
                  </Link>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {stamp}
    </section>
  );
}

function TaskRow({ task: t }: { task: ActivationTask }) {
  const body = (
    <>
      <span
        aria-hidden="true"
        className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
          t.done ? 'bg-success-light text-success-strong' : 'border border-border text-transparent'
        }`}
      >
        <Check className="size-3" />
      </span>
      <span className="min-w-0">
        <span className={`block text-sm font-medium ${t.done ? 'text-ink-muted line-through' : 'text-ink'}`}>
          {t.title}
          {t.goal && !t.done && <span className="ml-1.5 text-xs font-semibold text-primary no-underline">· traguardo</span>}
          {t.optional && (
            <span className="ml-1.5 text-xs font-normal text-ink-muted no-underline">
              · facoltativo{t.key === 'pos' ? ', se hai una cassa' : ''}
            </span>
          )}
        </span>
        {t.unknown ? (
          <span className="block text-xs font-medium text-warning-strong mt-0.5" data-testid="activation-task-unknown">
            Stato non verificabile: la fonte non ha risposto.
          </span>
        ) : (
          !t.done && <span className="block text-xs text-ink-muted mt-0.5">{t.unlocks}</span>
        )}
      </span>
    </>
  );
  // UX-10: con percorsi alternativi, la riga offre la SCELTA (due comandi)
  // invece di un unico link che decide per l'utente.
  if (t.choices && !t.done) {
    return (
      <li className="px-5 py-3" data-testid={`activation-task-${t.key}`}>
        <div className="flex items-start gap-3">{body}</div>
        <div className="mt-2 ml-8 flex flex-wrap gap-2">
          {t.choices.map((c) => (
            <Link key={c.href} href={c.href} className={choiceClass}>
              {c.label} →
            </Link>
          ))}
        </div>
      </li>
    );
  }
  return (
    <li data-testid={`activation-task-${t.key}`}>
      <Link
        href={t.href}
        className={`flex items-start gap-3 px-5 py-3 transition-colors ${t.done ? 'opacity-60' : 'hover:bg-surface-offset'}`}
      >
        {body}
      </Link>
    </li>
  );
}
