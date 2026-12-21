// Simula il metodo richiesto a Telegram nel corpo HTTP. Non è una ricevuta.
// Conserva anche un eventuale invio diretto affinché i test vedano i doppioni.
export async function captureNotice(response: Response, sent: import('./telegram-fake').Sent[]) {
  if (response.status !== 200) return;
  const body = await response.json();
  if (body.method !== 'sendMessage') return;
  if (!Number.isSafeInteger(body.chat_id) || typeof body.text !== 'string' || !body.text.trim()) {
    throw new Error('Avviso Telegram non valido');
  }
  sent.push({ chatId: body.chat_id, text: body.text, buttons: [] });
}
