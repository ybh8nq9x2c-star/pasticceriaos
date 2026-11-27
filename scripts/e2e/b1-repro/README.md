# B1/B2 — riproduzione del ping di React perso durante il render

Materiale del «Fix pre-V7» (`UX_REMEDIATION_REPORT.md`) e dell'ADR 010. La correzione vive in
`scripts/patches/react-render-phase-ping.mjs` (postinstall); qui si può toglierla dalla copia per riprodurre il difetto. Tutto agisce sulla **copia** dell'app
che `scripts/e2e/local.sh` costruisce in `~/.bakeryos-e2e/app`: il repo e i suoi `node_modules` non vengono toccati.

```bash
bash scripts/e2e/local.sh stack && bash scripts/e2e/local.sh seed
# build della copia: B1_REPRO = (vuoto: con la correzione ADR 010) | instrument | unfixed | instrument+unfixed
E2E_APP_PREBUILD=scripts/e2e/b1-repro/prebuild.sh B1_REPRO=instrument+unfixed bash scripts/e2e/local.sh app
bash scripts/e2e/local.sh test tests/10-faseA-bakery-setup.spec.ts   # crea le ricette (A1–A5)
node scripts/e2e/b1-repro/repeat-nav.mjs 20                          # B1: N click lista → ricetta
bash scripts/e2e/local.sh test tests/90-sales-area.spec.ts --repeat-each=5   # B2: prenotazione/vendita
```

Esiti misurati il 2026-11-27 (Next 15.5.29, React 19.2.0-canary-0bdb9206); «backport» = la correzione ADR 010:

| Build della copia | B1 (click ricetta) | B2 (spec 90 ×5) |
|---|---|---|
| `3a36fb6` (checkpoint) | 1/12 | — |
| `3a36fb6` + backport | **12/12** | — |
| HEAD | 20/20 (tempi favorevoli) | 43/43 |
| HEAD + `instrument` | 0/7 (3 + 4 via `local.sh`: deterministico) | prenotazione 0/5 (righe nel DB: il server le ha eseguite) |
| HEAD + `instrument+backport` | **3/3, 20/20** | **43/43** |
