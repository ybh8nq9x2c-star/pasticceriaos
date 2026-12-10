# Prova su un DDT vero (2026-12-10)

Su richiesta del titolare, una sola foto di un DDT vero (scattata col telefono, carta colorata, 15 righe,
quantità decimali, sconti, destinatario coperto) è passata dal percorso del canale con i tre modelli e il
prompt attuale dei DDT. La foto e la lettura integrale NON sono nel repo. Un solo giro: è un'indicazione,
non una misura. Lancio: `CHANNEL_BENCH_PARTS=vera CHANNEL_BENCH_REAL_PHOTO=<png> … run.sh paid <modelli>`.

| Modello | Righe ricostruite | Quantità giuste | Numero, data, fornitore, totale | Attesa | Costo misurato |
|---|---|---|---|---|---|
| claude-sonnet-5-5 | 15/15 | 14 giuste + 1 aperta (unità «CFZ», chiesta al cliente) | tutti giusti | 11,7 s | 0,025 $ |
| claude-opus-5-5 | 15/15 | 14 giuste + 1 aperta (la stessa) | tutti giusti | 15,1 s | 0,050 $ |
| claude-haiku-5-5 | 0/15 | — | nessuno | 8,4 s | 0,001 $ |

- Sonnet e Opus: stesse 15 righe, stesse quantità, prezzo netto calcolato dallo sconto; l'unica riga aperta
  ha un'unità che BakeryOs non converte da solo e la chiede prima di salvare (comportamento voluto).
- Haiku ha letto quasi tutti i valori, ma li ha scritti come testo continuo anziché una riga per articolo:
  BakeryOs non trova la tabella e risponde che le righe mancano. Ha anche sbagliato un codice articolo.
  Stesso difetto visto su metà dei DDT sintetici (RISULTATI.md §3).
- L'attesa è 3–4 volte quella dei DDT sintetici: il foglio vero ha molto più testo da trascrivere
  (circa 2.000 token di uscita contro 300).
- Lettura attuale (MiMo) non misurata: le sue chiavi non erano disponibili al banco.
