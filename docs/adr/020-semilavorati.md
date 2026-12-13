# 020 · Semilavorati in laboratorio

## Scelta

Una ricetta può servire sia per il banco sia per produrre una base. Le due operazioni hanno rese e destinazioni diverse. Il comando «Segna prodotto» continua a caricare i pezzi a banco. La sezione «Semilavorati» in Produzione carica un ingrediente interno. Una singola operazione ha sempre una sola destinazione.

## Esempio di turno

1. Nella scheda della crema scegli «Usa la ricetta anche come semilavorato». Indica 10 kg per dose e i giorni alla scadenza stabiliti dal laboratorio. Con zero il lotto scade il giorno di produzione. L’unità rimane fissa. Le modifiche alla durata valgono per i lotti successivi.
2. Nella ricetta di 100 cornetti scegli «Base · Crema» e indica 3 kg. Se la crema è già pronta e valida alla data prevista, il piano usa la scorta. Altrimenti propone le dosi da preparare e somma gli ingredienti delle basi mancanti a quelli del piano.
3. Dal piano apri «Prepara 1 dose». Controlla la resa, correggila se necessario e registra il carico. Il laboratorio scarica gli ingredienti della dose e crea un lotto con la quantità effettiva. Puoi tornare al piano dal collegamento sotto il modulo.
4. Registra i 100 cornetti. Da un lotto di 10 kg restano 7 kg. Se per preparare la crema sono serviti 8 litri di latte a 2 €/l, il costo del lotto è 16 € e la crema usata nei cornetti costa 4,80 €. Il latte si scarica una sola volta.

## Regole di magazzino

- `configure_preparation` associa una ricetta attiva a un ingrediente della stessa pasticceria. `replace_recipe_lines` aggiorna scheda e composizione in un’unica transazione. Il database rifiuta i cicli anche fra più ricette.
- `make_preparation` verifica il ruolo, l’impronta della ricetta, la resa attesa, la durata e il giorno di lavoro. Riutilizzare la stessa chiave con gli stessi dati restituisce il carico già registrato. Ingredienti, movimenti, lotto, consumi e costo vengono scritti insieme.
- `post_production_items` consuma per primi i lotti con scadenza più vicina, inclusa la giornata di scadenza nel fuso Europe/Rome. Ogni consumo di una base richiede lotti validi sufficienti. Per le materie prime del laboratorio sono ammesse anche giacenze senza lotto. Le quantità dei lotti scaduti restano escluse.
- I costi delle materie prime usano il prezzo corrente al momento della preparazione. Le basi consumate usano il costo dei singoli lotti prelevati. Il costo unitario divide il costo degli ingredienti per la resa effettiva. Se manca un prezzo, il lotto resta senza costo e il ricettario conserva l’ultimo costo noto. Il calcolo esclude lavoro, energia e confezionamento.
- I piani aperti considerano solo le dosi ancora da registrare. La simulazione di più giorni riutilizza le eccedenze fino alla scadenza. La scorta prevista non è una prenotazione. Il database verifica di nuovo i saldi alla conferma.
- Solo le materie prime entrano negli ordini. La chat elenca le lavorazioni e suggerisce gli acquisti. Per registrare un lotto si usa Produzione. La simulazione del forno mantiene i tempi dichiarati per la ricetta.

## Rilascio e verifiche

Prima del rilascio del codice applicare in ordine le migrazioni 120 e 121 della catena `supabase/migrations_v2/CHAIN`, con il commit della 120 completato prima della 121. I valori degli enum servono nella seconda migrazione. Le ricette esistenti richiedono una configurazione esplicita solo quando si vuole usarle anche come basi.

I controlli mirati sono in `supabase/tests/preparations.test.sql`, `modules/production/__tests__/preparation-plan.test.ts` e `e2e/tests/9993-semilavorati.spec.ts`. Il percorso ricorrente senza basi è coperto da `e2e/tests/9992-turno-rapido.spec.ts`. I test con scritture usano esclusivamente dati locali sintetici.
