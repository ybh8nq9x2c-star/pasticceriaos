# =============================================================================
# B1/B2 — backport SPERIMENTALE della correzione React (react/react#37805) sulla
# COPIA dell'app (scripts/e2e/local.sh, ~/.bakeryos-e2e/app). Mai sul repo.
# pingSuspendedRoot: un ping che arriva DURANTE il render, con la root già
# RootSuspendedWithDelay, viene registrato in workInProgressRootPingedLanes
# invece di essere scartato. Vedi docs/adr/010-react-render-phase-ping.md.
# Uso: python3 backport.py <cartella node_modules>
# =============================================================================
import sys, glob
n = 0
for p in glob.glob(sys.argv[1] + '/next/dist/compiled/react-dom*/cjs/react-dom-client.production.js') + glob.glob(sys.argv[1] + '/next/dist/compiled/react-dom*/cjs/react-dom-profiling.profiling.js'):
    s = open(p).read()
    old = "? 0 === (executionContext & 2) && prepareFreshStack(root, 0)\n      : (workInProgressRootPingedLanes |= pingedLanes),"
    new = "? 0 === (executionContext & 2)\n        ? prepareFreshStack(root, 0)\n        : (workInProgressRootPingedLanes |= pingedLanes)\n      : (workInProgressRootPingedLanes |= pingedLanes),"
    c = s.count(old)
    if c: s = s.replace(old, new); open(p, 'w').write(s); n += c; print('patched', p.split('compiled/')[1], c)
print('total', n)
if n == 0: sys.exit('pattern non trovato: versione di Next diversa da 15.5.29?')
