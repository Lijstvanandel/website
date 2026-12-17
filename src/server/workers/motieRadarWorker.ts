import { Worker } from "node:worker_threads";

// ============================================================================
// MOTIE-RADAR WORKER THREAD (TF-IDF + INVERTED INDEX CLUSTERING & LOCAL MATCH)
// Runs CPU-intensive Dutch normalization, inverted-index candidate pairing,
// cosine similarity clustering, and local municipality overlap scoring in an
// isolated OS Worker Thread so the Node.js event loop stays completely responsive.
// Uses inline CommonJS Worker script (identical to pdfWorkerPool.ts) so bundled
// CJS builds (dist/server.cjs) and tsx dev mode both work reliably.
// ============================================================================

export interface WorkerMotionInput {
  id: string;
  municipalityCode: string;
  municipalityName?: string;
  title: string;
  summaryText?: string | null;
  meetingDate?: string | null;
  supportPct: number;
  breadthScore: number;
  party?: string | null;
}

export interface WorkerLocalRefInput {
  id: string;
  title: string;
  text?: string | null;
  date?: string | null;
  sourceType: "rk_motion" | "rk_local_doc" | "dossier" | "toezegging" | "agenda_topic";
  sourceUrl?: string | null;
}

export interface WorkerClusteringRequest {
  motions: WorkerMotionInput[];
  localRefs: WorkerLocalRefInput[];
  municipalityNames: string[];
  partyNames: string[];
  similarityThreshold: number;
  maxDocFreqRatio?: number;
  localMatchMinSimilarity?: number;
}

export interface WorkerLocalMatchResult {
  id: string;
  title: string;
  date: string | null;
  sourceType: WorkerLocalRefInput["sourceType"];
  sourceUrl: string | null;
  similarity: number;
}

export interface WorkerClusterOutput {
  motionIds: string[];
  representativeMotionId: string;
  canonicalTitle: string;
  topTerms: string[];
  avgIntraSimilarity: number;
  localMatches: WorkerLocalMatchResult[];
}

export interface WorkerClusteringStats {
  inputMotions: number;
  totalPossiblePairs: number;
  evaluatedPairs: number;
  matchedEdges: number;
  skippedHighFreqTermsCount: number;
  skippedHighFreqTermsSample: string[];
  clustersFormed: number;
  durationMs: number;
  executedInWorker: boolean;
}

export interface WorkerClusteringResponse {
  clusters: WorkerClusterOutput[];
  stats: WorkerClusteringStats;
}

const DEFAULT_WORKER_TIMEOUT_MS = 60_000;

// ============================================================================
// INLINE WORKER SCRIPT (SELF-CONTAINED COMMONJS FOR CJS BUNDLE COMPATIBILITY)
// ============================================================================

const MOTIE_RADAR_WORKER_SCRIPT = `
const { parentPort } = require('node:worker_threads');

const DUTCH_STOPWORDS = new Set([
  'de','het','een','van','voor','met','aan','uit','op','in','bij','naar','tot','over','onder',
  'door','tegen','tussen','om','te','als','dat','die','dit','deze','er','worden','wordt','zijn',
  'was','waren','heeft','hebben','had','kan','kunnen','moet','moeten','zal','zullen','mag','mogen',
  'niet','geen','meer','minder','ook','nog','wel','maar','want','dus','of','en','dan','toch','reeds',
  'al','steeds','verder','samen','hier','daar','waar','hoe','wie','wat','hun','haar','ons','onze',
  'uw','mijn','zijn','zich','men','alle','elke','elk','andere','ander','veel','zeer','erg','heel',
  'nieuwe','nieuw','betere','beter','goed','goede','grote','groot','kleine','klein','eigen',
  'college','raad','gemeenteraad','gemeente','gemeenten','gemeentelijke','gemeentelijk',
  'verzoekt','constaterende','overwegende','besluit','besluiten','inzake','betreffende','rondom',
  'richting','extra','aantal','jaar','jaren','maand','maanden','tijd','binnen','buiten','via',
  'zoals','waarbij','waarin','waarop','waarvoor','indien','omdat','zodat','terwijl','echter',
  'tevens','daarnaast','hierbij','hiermee','daarmee','daarom','volgens','tijdens','sinds','vanaf',
  'motie','moties','amendement','voorstel','raadsvoorstel','agendapunt','behandeling','stuk',
  'vreemd','orde','dag','nummer','nr','fractie','fracties','burgemeester','wethouders','b&w',
  'mogelijk','mogelijke','mogelijkheden','onderzoek','onderzoeken','inzetten','kijken','bekijken',
  'vragen','oproepen','pleiten','zorgen','maken','doen','gaan','laten','komen','geven','nemen',
  'houden','blijven','stellen','brengen','zetten','zien','weten','vinden','staan','liggen'
]);

const SHORT_DOMAIN_TOKENS = new Set(['ov', 'eu', 'ic', 'ai', 'ev']);

function lightDutchStem(word) {
  let w = word;
  if (w.length < 4) return w;
  if (w.endsWith('heden') && w.length >= 8) return w.slice(0, -5) + 'heid';
  if (w.endsWith('ingen') && w.length >= 8) return w.slice(0, -2);
  if (w.endsWith('aties') && w.length >= 8) return w.slice(0, -1);
  if (w.endsWith('ering') && w.length >= 8) return w.slice(0, -3);
  if (w.endsWith('eren') && w.length >= 7) return w.slice(0, -2);
  if (w.endsWith('en') && w.length >= 6) return w.slice(0, -2);
  if (w.endsWith('es') && w.length >= 6) return w.slice(0, -2);
  if (w.endsWith('s') && w.length >= 6 && !w.endsWith('is') && !w.endsWith('us')) return w.slice(0, -1);
  if (w.endsWith('e') && w.length >= 6 && !w.endsWith('ie')) return w.slice(0, -1);
  return w;
}

function stripDiacritics(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '');
}

function buildDynamicStopSet(municipalityNames, partyNames) {
  const dyn = new Set();
  const addTokens = (list) => {
    for (const item of list || []) {
      const cleaned = stripDiacritics(item).replace(/[^a-z0-9\\s-]/g, ' ');
      for (const tok of cleaned.split(/[\\s-]+/)) {
        if (tok.length >= 3) {
          dyn.add(tok);
          dyn.add(lightDutchStem(tok));
        }
      }
    }
  };
  addTokens(municipalityNames);
  addTokens(partyNames);
  return dyn;
}

function tokenizeDutch(rawText, dynamicStopSet) {
  let text = stripDiacritics(rawText);
  // Strip common Dutch motion prefixes and numbering
  text = text
    .replace(/\\bmotie\\s+vreemd\\s+aan\\s+de\\s+orde\\s+van\\s+de\\s+dag\\b/g, ' ')
    .replace(/\\bmotie\\s+vreemd\\b/g, ' ')
    .replace(/\\bmotie\\s*(?:nr\\.?|nummer)?\\s*[a-z]?\\d+(?:[./-]\\d+)?\\b/g, ' ')
    .replace(/\\b(?:20\\d{2}|19\\d{2})\\b/g, ' ')
    .replace(/[^a-z0-9\\s-]/g, ' ');

  const rawParts = text.split(/\\s+/);
  const tokens = [];
  for (const part of rawParts) {
    if (!part) continue;
    // Keep meaningful compound tokens AND split hyphenated parts
    const cleanWhole = part.replace(/^-+|-+$/g, '');
    if (!cleanWhole) continue;

    const pieces = cleanWhole.includes('-') ? [cleanWhole.replace(/-/g, ''), ...cleanWhole.split('-')] : [cleanWhole];
    for (const piece of pieces) {
      if (!piece) continue;
      if (/^\\d+$/.test(piece)) continue;
      if (piece.length < 3 && !SHORT_DOMAIN_TOKENS.has(piece)) continue;
      if (DUTCH_STOPWORDS.has(piece) || dynamicStopSet.has(piece)) continue;
      const stemmed = lightDutchStem(piece);
      if (stemmed.length < 2) continue;
      if (DUTCH_STOPWORDS.has(stemmed) || dynamicStopSet.has(stemmed)) continue;
      tokens.push(stemmed);
    }
  }
  return tokens;
}

function buildSparseTfIdfVector(tokens, idfMap, defaultIdf) {
  const tf = new Map();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) || 0) + 1);
  }
  const vec = new Map();
  let normSq = 0;
  for (const [term, count] of tf.entries()) {
    const idf = idfMap.has(term) ? idfMap.get(term) : defaultIdf;
    if (idf <= 0) continue;
    const weight = (1 + Math.log(count)) * idf;
    vec.set(term, weight);
    normSq += weight * weight;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (const [term, val] of vec.entries()) {
      vec.set(term, val / norm);
    }
  }
  return vec;
}

function cosineSparse(vecA, vecB) {
  if (vecA.size === 0 || vecB.size === 0) return 0;
  const [small, large] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  let dot = 0;
  for (const [term, weight] of small.entries()) {
    const other = large.get(term);
    if (other !== undefined) {
      dot += weight * other;
    }
  }
  return dot;
}

function cleanCanonicalTitle(rawTitle) {
  let t = String(rawTitle || '').trim();
  t = t
    .replace(/^motie\\s+vreemd\\s+aan\\s+de\\s+orde\\s+van\\s+de\\s+dag\\s*[:-]?\\s*/i, '')
    .replace(/^motie\\s*(?:nr\\.?|nummer)?\\s*[a-z]?\\d*(?:[./-]\\d+)?\\s*[:-]?\\s*/i, '')
    .replace(/^["'\\u2018\\u2019\\u201C\\u201D]+|["'\\u2018\\u2019\\u201C\\u201D]+$/g, '')
    .trim();
  if (!t) return String(rawTitle || '').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function runClusteringCore(req) {
  const startedAt = Date.now();
  const motions = Array.isArray(req.motions) ? req.motions : [];
  const localRefs = Array.isArray(req.localRefs) ? req.localRefs : [];
  const similarityThreshold = typeof req.similarityThreshold === 'number' ? req.similarityThreshold : 0.52;
  const maxDocFreqRatio = typeof req.maxDocFreqRatio === 'number' ? req.maxDocFreqRatio : 0.25;
  const localMatchMinSim = typeof req.localMatchMinSimilarity === 'number' ? req.localMatchMinSimilarity : 0.24;

  const N = motions.length;
  if (N === 0) {
    return {
      clusters: [],
      stats: {
        inputMotions: 0,
        totalPossiblePairs: 0,
        evaluatedPairs: 0,
        matchedEdges: 0,
        skippedHighFreqTermsCount: 0,
        skippedHighFreqTermsSample: [],
        clustersFormed: 0,
        durationMs: Date.now() - startedAt,
        executedInWorker: true,
      },
    };
  }

  const dynamicStopSet = buildDynamicStopSet(req.municipalityNames, req.partyNames);

  // 1. Tokenize every motion (title weighted 2x over summary so core topic dominates)
  const motionTokens = new Array(N);
  const motionUniqueTerms = new Array(N);
  const titleTermCounts = new Array(N);
  const dfMap = new Map();

  for (let i = 0; i < N; i++) {
    const m = motions[i];
    const titleToks = tokenizeDutch(m.title || '', dynamicStopSet);
    const summaryToks = m.summaryText ? tokenizeDutch(String(m.summaryText).slice(0, 600), dynamicStopSet) : [];
    const combined = [...titleToks, ...titleToks, ...summaryToks];
    motionTokens[i] = combined;
    titleTermCounts[i] = new Set(titleToks).size;

    const uniq = new Set(combined);
    motionUniqueTerms[i] = uniq;
    for (const term of uniq) {
      dfMap.set(term, (dfMap.get(term) || 0) + 1);
    }
  }

  // 2. Build IDF & skip overly common terms occurring in >25% of motions (when corpus >= 40)
  //    In small corpora (<40 motions), a real 4-municipality trend can legitimately exceed 25% of rows.
  const idfMap = new Map();
  const skippedHighFreq = new Set();
  const applyHighFreqFilter = N >= 40;

  for (const [term, df] of dfMap.entries()) {
    const ratio = df / N;
    if (applyHighFreqFilter && ratio > maxDocFreqRatio) {
      skippedHighFreq.add(term);
      continue;
    }
    const idf = Math.log((N + 1) / (df + 1)) + 1;
    idfMap.set(term, idf);
  }

  // 3. Build TF-IDF vectors and Inverted Index on rarer terms ONLY
  const vectors = new Array(N);
  const invertedIndex = new Map();

  for (let i = 0; i < N; i++) {
    const filteredTokens = motionTokens[i].filter((t) => !skippedHighFreq.has(t));
    // Fallback: if every token in a motion was >25% frequent, keep its tokens for vectorization only
    const usableTokens = filteredTokens.length > 0 ? filteredTokens : motionTokens[i];
    const vec = buildSparseTfIdfVector(usableTokens, idfMap, 1.0);
    vectors[i] = vec;

    for (const term of vec.keys()) {
      if (skippedHighFreq.has(term)) continue;
      let posting = invertedIndex.get(term);
      if (!posting) {
        posting = [];
        invertedIndex.set(term, posting);
      }
      posting.push(i);
    }
  }

  // 4. Candidate pair generation via Inverted Index (strictly avoids O(N^2))
  // Only evaluate pairs sharing >=2 rare terms, OR >=1 strongly specific term for short titles (<=3 terms)
  const adjacency = Array.from({ length: N }, () => []);
  let evaluatedPairs = 0;
  let matchedEdges = 0;

  for (let i = 0; i < N; i++) {
    const vecI = vectors[i];
    if (vecI.size === 0) continue;

    const sharedCounts = new Map();
    const maxSharedIdf = new Map();

    for (const term of vecI.keys()) {
      const posting = invertedIndex.get(term);
      if (!posting || posting.length < 2) continue;
      const termIdf = idfMap.get(term) || 1.0;

      for (let p = 0; p < posting.length; p++) {
        const j = posting[p];
        if (j <= i) continue;
        sharedCounts.set(j, (sharedCounts.get(j) || 0) + 1);
        const prevMax = maxSharedIdf.get(j) || 0;
        if (termIdf > prevMax) {
          maxSharedIdf.set(j, termIdf);
        }
      }
    }

    for (const [j, shared] of sharedCounts.entries()) {
      const isShortPair = titleTermCounts[i] <= 3 || titleTermCounts[j] <= 3;
      const topIdf = maxSharedIdf.get(j) || 0;
      const qualifies = shared >= 2 || (shared >= 1 && isShortPair && topIdf >= 1.25);
      if (!qualifies) continue;

      evaluatedPairs += 1;
      const sim = cosineSparse(vecI, vectors[j]);
      if (sim >= similarityThreshold) {
        matchedEdges += 1;
        adjacency[i].push({ target: j, sim });
        adjacency[j].push({ target: i, sim });
      }
    }
  }

  // 5. Greedy seed-centered clustering (prevents transitive chaining in large components)
  // Order seeds by number of high-similarity neighbors, then supportPct
  const indices = Array.from({ length: N }, (_, idx) => idx);
  indices.sort((a, b) => {
    const degDiff = adjacency[b].length - adjacency[a].length;
    if (degDiff !== 0) return degDiff;
    return (motions[b].supportPct || 0) - (motions[a].supportPct || 0);
  });

  const assigned = new Uint8Array(N);
  const rawClusters = [];

  for (const seed of indices) {
    if (assigned[seed]) continue;
    assigned[seed] = 1;
    const members = [seed];
    const memberSet = new Set([seed]);

    // Initialize centroid from seed vector
    const centroid = new Map(vectors[seed]);
    let simSum = 0;
    let simCount = 0;

    // Gather direct neighbors + 2-hop candidates sorted by similarity to seed
    const candidates = new Map();
    for (const edge of adjacency[seed]) {
      if (!assigned[edge.target]) {
        candidates.set(edge.target, edge.sim);
      }
    }

    const sortedCandidates = Array.from(candidates.entries()).sort((a, b) => b[1] - a[1]);
    for (const [candIdx, directSim] of sortedCandidates) {
      if (assigned[candIdx]) continue;
      // Verify similarity against normalized current centroid to avoid topic drift
      let cNormSq = 0;
      for (const v of centroid.values()) cNormSq += v * v;
      const cNorm = Math.sqrt(cNormSq) || 1;
      let dot = 0;
      for (const [term, w] of vectors[candIdx].entries()) {
        const cw = centroid.get(term);
        if (cw !== undefined) dot += w * (cw / cNorm);
      }
      const effectiveSim = Math.max(directSim * 0.4 + dot * 0.6, Math.min(directSim, dot));
      if (effectiveSim >= similarityThreshold * 0.92 && dot >= similarityThreshold * 0.85) {
        assigned[candIdx] = 1;
        members.push(candIdx);
        memberSet.add(candIdx);
        simSum += dot;
        simCount += 1;
        for (const [term, w] of vectors[candIdx].entries()) {
          centroid.set(term, (centroid.get(term) || 0) + w);
        }
      }
    }

    // Also pull in 2-hop neighbors that match the established centroid strongly
    const secondHop = new Set();
    for (const mIdx of members) {
      for (const edge of adjacency[mIdx]) {
        if (!assigned[edge.target] && !memberSet.has(edge.target)) {
          secondHop.add(edge.target);
        }
      }
    }
    if (secondHop.size > 0) {
      let cNormSq = 0;
      for (const v of centroid.values()) cNormSq += v * v;
      const cNorm = Math.sqrt(cNormSq) || 1;
      for (const candIdx of secondHop) {
        if (assigned[candIdx]) continue;
        let dot = 0;
        for (const [term, w] of vectors[candIdx].entries()) {
          const cw = centroid.get(term);
          if (cw !== undefined) dot += w * (cw / cNorm);
        }
        if (dot >= similarityThreshold) {
          assigned[candIdx] = 1;
          members.push(candIdx);
          memberSet.add(candIdx);
          simSum += dot;
          simCount += 1;
          for (const [term, w] of vectors[candIdx].entries()) {
            centroid.set(term, (centroid.get(term) || 0) + w);
          }
        }
      }
    }

    // Normalize final centroid
    let finalNormSq = 0;
    for (const v of centroid.values()) finalNormSq += v * v;
    const finalNorm = Math.sqrt(finalNormSq) || 1;
    const normCentroid = new Map();
    for (const [term, val] of centroid.entries()) {
      normCentroid.set(term, val / finalNorm);
    }

    const topTerms = Array.from(normCentroid.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([t]) => t);

    // Pick best representative motion (highest supportPct + centrality + descriptive title)
    let repIdx = members[0];
    let bestRepScore = -Infinity;
    for (const idx of members) {
      const m = motions[idx];
      const centSim = cosineSparse(vectors[idx], normCentroid);
      const titleLen = String(m.title || '').trim().length;
      const lenBonus = titleLen >= 18 && titleLen <= 110 ? 0.15 : 0;
      const repScore = centSim * 2 + (m.supportPct || 0) / 200 + (m.breadthScore || 0) / 100 + lenBonus;
      if (repScore > bestRepScore) {
        bestRepScore = repScore;
        repIdx = idx;
      }
    }

    rawClusters.push({
      members,
      repIdx,
      normCentroid,
      topTerms,
      avgIntraSimilarity: simCount > 0 ? Number((simSum / simCount).toFixed(3)) : 1.0,
    });
  }

  // 6. Build inverted index over local references (Poort 5) for fast TF-IDF matching
  const localRefCount = localRefs.length;
  const localVectors = new Array(localRefCount);
  const localInvertedIndex = new Map();
  const fallbackLocalIdf = Math.log((N + 2) / 2) + 1;

  for (let r = 0; r < localRefCount; r++) {
    const ref = localRefs[r];
    const titleToks = tokenizeDutch(ref.title || '', dynamicStopSet);
    const bodyToks = ref.text ? tokenizeDutch(String(ref.text).slice(0, 800), dynamicStopSet) : [];
    const combined = [...titleToks, ...titleToks, ...bodyToks];
    const vec = buildSparseTfIdfVector(combined, idfMap, fallbackLocalIdf);
    localVectors[r] = vec;
    for (const term of vec.keys()) {
      let posting = localInvertedIndex.get(term);
      if (!posting) {
        posting = [];
        localInvertedIndex.set(term, posting);
      }
      posting.push(r);
    }
  }

  // 7. Match each cluster against local references
  const clustersOut = rawClusters.map((c) => {
    const candidateRefIndices = new Set();
    for (const term of c.normCentroid.keys()) {
      const posting = localInvertedIndex.get(term);
      if (!posting) continue;
      for (let p = 0; p < posting.length; p++) {
        candidateRefIndices.add(posting[p]);
      }
    }

    const localMatches = [];
    for (const rIdx of candidateRefIndices) {
      const sim = cosineSparse(c.normCentroid, localVectors[rIdx]);
      if (sim >= localMatchMinSim) {
        const ref = localRefs[rIdx];
        localMatches.push({
          id: ref.id,
          title: ref.title,
          date: ref.date || null,
          sourceType: ref.sourceType,
          sourceUrl: ref.sourceUrl || null,
          similarity: Number(sim.toFixed(3)),
        });
      }
    }

    localMatches.sort((a, b) => b.similarity - a.similarity);

    return {
      motionIds: c.members.map((idx) => motions[idx].id),
      representativeMotionId: motions[c.repIdx].id,
      canonicalTitle: cleanCanonicalTitle(motions[c.repIdx].title),
      topTerms: c.topTerms,
      avgIntraSimilarity: c.avgIntraSimilarity,
      localMatches: localMatches.slice(0, 6),
    };
  });

  return {
    clusters: clustersOut,
    stats: {
      inputMotions: N,
      totalPossiblePairs: Math.floor((N * (N - 1)) / 2),
      evaluatedPairs,
      matchedEdges,
      skippedHighFreqTermsCount: skippedHighFreq.size,
      skippedHighFreqTermsSample: Array.from(skippedHighFreq).slice(0, 15),
      clustersFormed: clustersOut.length,
      durationMs: Date.now() - startedAt,
      executedInWorker: true,
    },
  };
}

parentPort.on('message', (task) => {
  try {
    const result = runClusteringCore(task.payload);
    parentPort.postMessage({ id: task.id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({
      id: task.id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
});
`;

// ============================================================================
// MAIN-THREAD INTERFACE: RUN IN ISOLATED OS WORKER THREAD
// ============================================================================

export async function runMotieRadarClusteringInWorker(
  payload: WorkerClusteringRequest,
  options?: { timeoutMs?: number }
): Promise<WorkerClusteringResponse> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;

  return new Promise<WorkerClusteringResponse>((resolve, reject) => {
    let settled = false;
    let worker: Worker;

    try {
      worker = new Worker(MOTIE_RADAR_WORKER_SCRIPT, { eval: true });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const cleanup = () => {
      clearTimeout(timer);
      worker.terminate().catch(() => {
        // ignore termination error
      });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Motie-Radar Worker Thread timeout na ${timeoutMs}ms.`));
    }, timeoutMs);

    worker.on("message", (msg: { id: number; ok: boolean; result?: WorkerClusteringResponse; error?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (msg && msg.ok && msg.result) {
        resolve(msg.result);
      } else {
        reject(new Error(msg?.error || "Onbekende fout in Motie-Radar Worker Thread."));
      }
    });

    worker.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    });

    worker.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Motie-Radar Worker Thread onverwacht beëindigd (exit code ${code}).`));
    });

    worker.postMessage({ id: 1, payload });
  });
}
