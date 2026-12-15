'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';

/**
 * Anche un errore applicativo è una risposta risolta. Con il reset automatico
 * di React si perderebbero i dati non salvati, inclusa la nota in conflitto.
 * Invia esplicitamente la bozza e lascia il modulo intatto fino alla navigazione.
 */
export function useIngredientForm(action: (previous: ActionState, data: FormData) => Promise<ActionState>) {
  const [state, dispatch, pending] = useActionState(action, IDLE_STATE);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.status === 'error') errorRef.current?.focus();
  }, [state]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  }

  return { state, pending, onSubmit, errorRef };
}
