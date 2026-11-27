# =============================================================================
# B1/B2 — strumentazione di debug sulla COPIA dell'app (mai sul repo): logga in
# console le sospensioni su righe Flight non ancora arrivate, la loro risoluzione
# (con o senza listener) e i ping di React (dentro/fuori dal render).
# Effetto collaterale utile: sposta i tempi e rende B1/B2 deterministici.
# Uso: python3 instrument.py <cartella node_modules>  (tramite prebuild.sh)
# =============================================================================
import sys
N = sys.argv[1] + '/next/dist/compiled'
def rep(p, old, new):
    s = open(p).read(); assert old in s, (p, old[:50]); open(p, 'w').write(s.replace(old, new, 1))
F = N + '/react-server-dom-webpack/cjs/react-server-dom-webpack-client.browser.production.js'
rep(F, '''    case "halted":
      throw chunk;
    default:
      throw chunk.reason;
  }
}
function wakeChunk''', '''    case "halted":
      console.log("[RSC] readChunk suspends", chunk.status, chunk.__id);
      throw chunk;
    default:
      throw chunk.reason;
  }
}
function wakeChunk''')
rep(F, '''    chunks.set(id, chunk));
  return chunk;
}''', '''    chunks.set(id, chunk));
  chunk.__id = id.toString(16);
  return chunk;
}''')
rep(F, '''function resolveModelChunk(response, chunk, value) {
  if ("pending" !== chunk.status) chunk.reason.enqueueModel(value);''', '''function resolveModelChunk(response, chunk, value) {
  if ("pending" === chunk.status) console.log("[RSC] resolved", chunk.__id, "listeners", chunk.value !== null);
  if ("pending" !== chunk.status) chunk.reason.enqueueModel(value);''')
D = N + '/react-dom/cjs/react-dom-client.production.js'
rep(D, '''function pingSuspendedRoot(root, wakeable, pingedLanes) {
  var pingCache = root.pingCache;''', '''function pingSuspendedRoot(root, wakeable, pingedLanes) {
  console.log("[R] ping", wakeable && wakeable.__id, "inRender", 0 !== (executionContext & 2), "exitStatus", workInProgressRootExitStatus);
  var pingCache = root.pingCache;''')
print('ok')
