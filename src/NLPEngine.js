// NLPEngine.js — custom client-side NLP for the B5 agri advisory bot.
// No external NLP libraries or APIs. Works in the browser (ES module) and in Node.

export function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
  return dp[a.length][b.length];
}

const NOUN_PREFIXES = ['mu', 'mi', 'ma', 'wa', 'vi', 'ki', 'm', 'u']; // longest first

export class NLPEngine {
  constructor(lexicon, opts = {}) {
    this.lex = lexicon;
    this.opts = { fuzzyMax: 2, minFuzzyLen: 5, negWindow: 3, intWindow: 2, minStem: 3, ...opts };
    this.stop = new Set(Object.values(lexicon.stopwords).flat());
    this.neg = new Set(lexicon.modifiers.negators);
    this.int = lexicon.modifiers.intensifiers;
    this._buildIndex();
    this._buildTfidf();
  }

  // ---------- Index construction ----------
  _norm(s) {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[’']/g, '').replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  _buildIndex() {
    this.index = new Map();      // surface term -> [{kind,id,lang}]
    this.stemIndex = new Map();  // stem of single-word term -> [{kind,id,lang}]
    this.maxN = 1;
    const add = (term, entry) => {
      const key = this._norm(term);
      if (!key) return;
      const push = (map, k) => {
        const list = map.get(k) || [];
        if (!list.some(e => e.kind === entry.kind && e.id === entry.id)) list.push(entry);
        map.set(k, list);
      };
      push(this.index, key);
      const words = key.split(' ');
      this.maxN = Math.max(this.maxN, words.length);
      if (words.length === 1) {
        const st = this.stem(key);
        if (st.length >= this.opts.minStem) push(this.stemIndex, st);
      }
    };
    for (const [id, terms] of Object.entries(this.lex.crops)) terms.forEach(t => add(t, { kind: 'crop', id, lang: 'multi' }));
    for (const [id, terms] of Object.entries(this.lex.parts)) terms.forEach(t => add(t, { kind: 'part', id, lang: 'multi' }));
    for (const [id, s] of Object.entries(this.lex.symptoms))
      for (const lang of ['en', 'sw', 'sheng']) (s[lang] || []).forEach(t => add(t, { kind: 'symptom', id, lang }));
    this.singleKeys = [...this.index.keys()].filter(k => !k.includes(' '));
  }

  // ---------- Tokenizer ----------
  tokenize(text) {
    const clauses = this._norm0(text).split(/[.,;!?\n]+/);
    const tokens = [];
    clauses.forEach((c, ci) => {
      c.split(/[^a-z0-9]+/).filter(Boolean).forEach(w => tokens.push({ i: tokens.length, norm: w, clause: ci }));
    });
    return tokens;
  }
  _norm0(text) { // keep punctuation (for clause splitting), drop accents/apostrophes
    return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '');
  }

  // ---------- Stemmer (Kiswahili verb/noun prefixes + light English) ----------
  stem(w) {
    const m = this.lex.swahili_morphology;
    const min = this.opts.minStem;
    if (w.length < 5) return w;
    // 1. infinitive ku-
    if (w.startsWith('ku') && w.length - 2 >= min + 1) return w.slice(2);
    // 2. subject prefix + tense marker (e.g. yana-, zime-, ina-)
    const subj = [...m.subject_prefixes].sort((a, b) => b.length - a.length);
    for (const s of subj)
      for (const t of m.tense_markers)
        if (w.startsWith(s + t) && w.length - s.length - t.length >= min) return w.slice(s.length + t.length);
    // 3. noun-class prefix (ma-, vi-, mi-, ...)
    for (const p of NOUN_PREFIXES)
      if (w.startsWith(p) && w.length - p.length >= min) return w.slice(p.length);
    // 4. light English: plural / -ing / -ed
    if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (/(ing|ed)$/.test(w) && w.length > 6) return w.replace(/(ing|ed)$/, '');
    if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }

  // ---------- Matching: n-gram -> exact -> stem -> fuzzy ----------
  _fuzzy(word, kinds, stem) {
    if (word.length < this.opts.minFuzzyLen) return null;
    const limit = Math.min(this.opts.fuzzyMax, Math.floor((word.length - 1) / 4));
    let best = null;
    // stem-level fuzzy (distance 1): handles typos inside conjugated verbs
    if (stem && stem.length >= 5)
      for (const [key, list] of this.stemIndex) {
        const entries = list.filter(e => kinds.includes(e.kind));
        if (entries.length && Math.abs(key.length - stem.length) <= 1 && levenshtein(stem, key) <= 1)
          best = { d: 1, key, entries, via: 'stem' };
      }
    if (best) return best;
    for (const key of this.singleKeys) {
      const entries = this.index.get(key).filter(e => kinds.includes(e.kind));
      if (!entries.length) continue;
      const d = levenshtein(word, key);
      if (d <= limit && (!best || d < best.d)) best = { d, key, entries };
    }
    return best;
  }

  _match(tokens, kinds, consume) {
    const used = new Set();
    const hits = [];
    for (let n = this.maxN; n >= 1; n--) {
      for (let i = 0; i + n <= tokens.length; i++) {
        const span = tokens.slice(i, i + n);
        if (span.some(t => t.clause !== span[0].clause)) continue;
        if (consume && span.some(t => used.has(t.i))) continue;
        if (n === 1 && (span[0].stop || this.neg.has(span[0].norm) || this.int[span[0].norm])) continue;
        const key = span.map(t => t.norm).join(' ');
        let entries = (this.index.get(key) || []).filter(e => kinds.includes(e.kind));
        let method = 'exact', cf = 0.9;
        if (!entries.length && n === 1) {
          const st = this.stem(key);
          entries = (this.stemIndex.get(st) || []).filter(e => kinds.includes(e.kind));
          if (entries.length && st.length >= this.opts.minStem) { method = 'stem'; cf = 0.85; } else entries = [];
        }
        if (!entries.length && n === 1) {
          const f = this._fuzzy(key, kinds, this.stem(key));
          if (f) { entries = f.entries; method = `fuzzy${f.via ? '-' + f.via : ''}(d=${f.d}→${f.key})`; cf = Math.max(0.5, 0.85 - 0.15 * f.d); }
        }
        if (!entries.length) continue;
        entries.forEach(e => hits.push({ ...e, start: i, end: i + n - 1, text: key, method, cf }));
        if (consume) span.forEach(t => used.add(t.i));
      }
    }
    return hits;
  }

  // ---------- Negation + intensifier handling ----------
  _context(tokens, h) {
    const clause = tokens[h.start].clause;
    let negated = false, factor = 1;
    for (let k = Math.max(0, h.start - this.opts.negWindow); k < h.start; k++)
      if (tokens[k].clause === clause && this.neg.has(tokens[k].norm)) negated = true;
    for (let k = Math.max(0, h.start - this.opts.intWindow); k <= Math.min(tokens.length - 1, h.end + this.opts.intWindow); k++)
      if (tokens[k].clause === clause && this.int[tokens[k].norm]) factor = Math.max(factor, this.int[tokens[k].norm]);
    return { negated, factor };
  }

  // ---------- TF-IDF (used for clarifying-question hints) ----------
  _buildTfidf() {
    this.docs = {};
    for (const [id, s] of Object.entries(this.lex.symptoms)) {
      const words = ['en', 'sw', 'sheng'].flatMap(l => s[l] || []).flatMap(t => this._norm(t).split(' ')).filter(Boolean);
      this.docs[id] = words.concat(words.map(w => this.stem(w)));
    }
    const N = Object.keys(this.docs).length, df = {};
    Object.values(this.docs).forEach(ws => new Set(ws).forEach(w => (df[w] = (df[w] || 0) + 1)));
    this.idf = Object.fromEntries(Object.entries(df).map(([w, c]) => [w, Math.log(N / c) + 1]));
  }
  _vec(words) {
    const tf = {};
    words.forEach(w => { if (this.idf[w]) tf[w] = (tf[w] || 0) + 1; });
    return Object.fromEntries(Object.entries(tf).map(([w, c]) => [w, c * this.idf[w]]));
  }
  cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (const w in a) { na += a[w] ** 2; if (b[w]) dot += a[w] * b[w]; }
    for (const w in b) nb += b[w] ** 2;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }
  suggest(tokens, top = 3) {
    const q = this._vec(tokens.filter(t => !t.stop).flatMap(t => [t.norm, t.stem]));
    return Object.entries(this.docs)
      .map(([id, ws]) => ({ id, label: this.lex.symptoms[id].label, score: +this.cosine(q, this._vec(ws)).toFixed(3) }))
      .filter(s => s.score >= 0.15).sort((a, b) => b.score - a.score).slice(0, top);
  }

  // ---------- Main entry point ----------
  analyze(text) {
    const tokens = this.tokenize(text);
    tokens.forEach(t => {
      t.stem = this.stem(t.norm);
      t.stop = this.stop.has(t.norm) && !this.int[t.norm] && !this.neg.has(t.norm);
      t.tag = this.neg.has(t.norm) ? 'NEG' : this.int[t.norm] ? 'INT' : t.stop ? 'STOP' : 'OTHER';
    });

    const entities = [];
    const facts = {};      // keys match kb.json conditions: "crop:maize", "leaf_yellowing"
    const negated = [];
    const addFact = (key, cf) => { facts[key] = Math.max(facts[key] || 0, +cf.toFixed(2)); };

    // Pass A: crops (no consumption so "viazi vinaoza" gives crop AND symptom)
    for (const h of this._match(tokens, ['crop'], false)) {
      entities.push({ kind: 'crop', id: h.id, text: h.text, method: h.method, cf: h.cf, lang: h.lang, negated: false });
      addFact(`crop:${h.id}`, h.cf);
      for (let k = h.start; k <= h.end; k++) tokens[k].tag = 'CROP';
    }
    // Pass B: plant parts + symptoms (longest phrase wins, tokens consumed)
    for (const h of this._match(tokens, ['part', 'symptom'], true)) {
      const { negated: neg, factor } = this._context(tokens, h);
      const cf = Math.min(1, h.cf * factor);
      entities.push({ kind: h.kind, id: h.id, text: h.text, method: h.method, cf: +cf.toFixed(2), lang: h.lang, negated: neg, intensity: factor });
      for (let k = h.start; k <= h.end; k++) tokens[k].tag = h.kind === 'part' ? 'PART' : neg ? 'NEG_SYMPTOM' : 'SYMPTOM';
      if (h.kind === 'symptom') { if (neg) negated.push(h.id); else addFact(h.id, cf); }
    }

    // Part binding: re-assign a generic symptom to the nearest plant part (e.g. spots near "berry" -> berry_spots_dark)
    for (const b of this.lex.part_bindings || []) {
      const spots = entities.filter(e => e.kind === 'symptom' && e.id === b.symptom && !e.negated);
      const parts = entities.filter(e => e.kind === 'part');
      for (const sp of spots) {
        const spPos = tokens.findIndex(t => t.norm === sp.text.split(' ')[0]);
        const near = parts.map(p => ({ p, d: Math.abs(tokens.findIndex(t => t.norm === p.text.split(' ')[0]) - spPos) }))
          .sort((x, y) => x.d - y.d)[0];
        if (near && near.d <= 4 && b.parts.includes(near.p.id)) {
          addFact(b.emit, sp.cf);
          entities.push({ ...sp, id: b.emit, method: `bound-to-${near.p.id}` });
          if (b.replace) delete facts[b.symptom];
        }
      }
    }

    const symptomsFound = entities.some(e => e.kind === 'symptom' && !e.negated);
    const languages = { en: 0, sw: 0, sheng: 0 };
    entities.filter(e => languages[e.lang] !== undefined).forEach(e => languages[e.lang]++);

    return {
      input: text,
      tokens: tokens.map(({ i, norm, stem, tag, stop }) => ({ i, norm, stem, tag, stop })),
      entities, facts, negated, languages,
      suggestions: symptomsFound ? [] : this.suggest(tokens)
    };
  }
}
