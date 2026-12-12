// InferenceEngine.js — decoupled reasoning engine for the B5 agri advisory bot.
// Input : NLPEngine.analyze() result + kb.json (+ optional lexicon for symptom labels)
// Output: diagnoses with CFs, advice, safety actions, follow-up questions, full rule trace.
// It knows nothing about A-Frame; a separate bridge component renders the result.

export class InferenceEngine {
  constructor(kb, lexicon = null) {
    this.kb = kb;
    this.domain = kb.rules.filter(r => r.type !== 'safety');
    this.safety = kb.rules.filter(r => r.type === 'safety');
    this.threshold = kb.meta.confidence_threshold;
    this.order = kb.meta.conflict_resolution;
    this.tierOf = {};
    for (const [tier, crops] of Object.entries(kb.meta.tiers)) crops.forEach(c => (this.tierOf[c] = Number(tier)));
    this.labels = {};
    if (lexicon) for (const [id, s] of Object.entries(lexicon.symptoms)) this.labels[id] = s.label;
  }

  // ---------- Conflict resolution ----------
  _spec(r) { return r.if.length + (r.not || []).length; }
  _criteria() {
    return {
      safety_first: r => (r.type === 'safety' ? 1 : 0),
      specificity:  r => this._spec(r),
      highest_cf:   r => (r.then.cf ?? 1),
      priority:     r => r.priority ?? 0
    };
  }
  _compare(a, b) {
    const c = this._criteria();
    for (const name of this.order) {
      const d = c[name](b) - c[name](a);
      if (d !== 0) return { d, by: name };
    }
    return { d: a.id.localeCompare(b.id), by: 'rule_order' };
  }

  // ---------- Working memory helpers ----------
  _top(wm) {
    const list = Object.entries(wm.diagnoses).map(([id, v]) => ({ id, cf: v.cf }));
    return list.sort((a, b) => b.cf - a.cf)[0] || null;
  }

  _flags(wm) {
    const crops = Object.keys(wm.facts).filter(k => k.startsWith('crop:')).map(k => k.slice(5));
    const supported = crops.filter(c => (this.tierOf[c] ?? 1) < 3);
    const symptoms = Object.keys(wm.facts).filter(k => !k.includes(':'));
    const top = this._top(wm);
    const confident = top && top.cf >= this.threshold;
    const flags = {
      'crop:unknown': crops.length === 0,
      'crop:any': supported.length > 0,
      'crop_tier:3': crops.length > 0 && supported.length === 0,
      'symptoms:present': symptoms.length > 0,
      'symptoms:none': symptoms.length === 0,
      'advice:chemical': !!(confident && this.kb.diagnoses[top.id]?.chemical && !wm.chemBlocked),
      'top_cf:below_threshold': symptoms.length > 0 && supported.length > 0 && !confident
    };
    for (const [id, v] of Object.entries(wm.diagnoses)) flags[`diagnosis:${id}`] = v.cf >= this.threshold;
    return flags;
  }

  _holds(cond, wm, flags) {
    if (cond in flags) return flags[cond];
    return (wm.facts[cond] ?? 0) > 0;
  }

  _eligible(r, wm, flags) {
    return r.if.every(c => this._holds(c, wm, flags)) &&
           !(r.not || []).some(n => (wm.facts[n] ?? 0) > 0);
  }

  _evidenceCF(r, wm) {
    const cfs = r.if.map(c => wm.facts[c]).filter(v => v !== undefined);
    return cfs.length ? Math.min(...cfs) : 1;
  }

  // ---------- Recognise-act cycle with explicit conflict resolution ----------
  _run(rules, wm, fire, label) {
    const fired = new Set();
    for (let cycle = 1; cycle <= 100; cycle++) {
      const flags = this._flags(wm);
      const cs = rules.filter(r => !fired.has(r.id) && this._eligible(r, wm, flags));
      if (!cs.length) break;
      cs.sort((a, b) => this._compare(a, b).d);
      const chosen = cs[0];
      const by = cs.length > 1 ? this._compare(cs[0], cs[1]).by : 'only_candidate';
      fired.add(chosen.id);
      wm.trace.push({ phase: label, cycle, rule: chosen.id, conflictSet: cs.map(r => r.id), resolvedBy: by, explain: chosen.explain, detail: fire(chosen) });
    }
  }

  // ---------- Main entry point ----------
  infer(nlp) {
    const wm = {
      facts: { ...nlp.facts },
      negated: new Set(nlp.negated || []),
      diagnoses: {}, warnings: [], questions: [], refer: null, chemBlocked: false, trace: []
    };

    // Phase 1: domain rules -> diagnoses with combined CFs
    this._run(this.domain, wm, r => {
      const contribution = +(r.then.cf * this._evidenceCF(r, wm)).toFixed(3);
      const d = (wm.diagnoses[r.then.diagnosis] ||= { cf: 0, rules: [] });
      d.cf = +(d.cf + contribution * (1 - d.cf)).toFixed(3);   // CF = CF1 + CF2*(1-CF1)
      d.rules.push(r.id);
      return `${r.then.diagnosis} +${contribution} → ${d.cf}`;
    }, 'diagnose');

    // Phase 2: safety interlocks and slot-filling (they win conflicts via safety_first)
    this._run(this.safety, wm, r => {
      const a = r.then;
      const top = this._top(wm);
      switch (a.action) {
        case 'block_pesticide':
          wm.chemBlocked = !!(top && top.id === 'mln' && top.cf >= this.threshold);
          wm.warnings.push(a.message); break;
        case 'append_warning': wm.warnings.push(a.message); break;
        case 'refer': wm.refer = a.message; break;
        case 'ask_more_and_block_pesticide': wm.chemBlocked = true; wm.questions.push(a.message); break;
        case 'ask_crop': case 'ask_symptoms': wm.questions.push(a.message); break;
      }
      return a.action;
    }, 'safety');

    return this._result(wm, nlp);
  }

  // ---------- Backward-chaining style follow-up questions ----------
  _nextQuestions(wm) {
    const best = new Map();
    for (const r of this.domain) {
      if ((r.not || []).some(n => (wm.facts[n] ?? 0) > 0)) continue;
      const need = r.if.filter(c => !((wm.facts[c] ?? 0) > 0));
      if (need.length === 0 || need.length > 2 || need.some(c => c.startsWith('crop:'))) continue;
      const matched = r.if.length - need.length;
      if (matched < 2) continue;                       // crop + at least one symptom already present
      const score = (matched / r.if.length) * r.then.cf;
      for (const s of need) {
        if (wm.negated.has(s)) continue;
        if (!best.has(s) || best.get(s).score < score)
          best.set(s, { symptom: s, label: this.labels[s] || s, diagnosis: r.then.diagnosis, rule: r.id, score: +score.toFixed(2) });
      }
    }
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 3);
  }

  _result(wm, nlp) {
    const diagnoses = Object.entries(wm.diagnoses)
      .map(([id, v]) => ({ id, name: this.kb.diagnoses[id]?.name || id, cf: v.cf, rules: v.rules }))
      .sort((a, b) => b.cf - a.cf);
    const top = diagnoses[0] && diagnoses[0].cf >= this.threshold ? diagnoses[0] : null;
    const second = diagnoses[1];
    const ambiguous = !!(top && second && second.cf >= this.threshold && top.cf - second.cf < 0.1);

    let advice = [];
    if (top && !wm.refer) {
      advice = [...(this.kb.diagnoses[top.id]?.advice || [])];
      if (wm.chemBlocked) advice = advice.filter(l => !/chemical|fungicide|insecticide|pesticide/i.test(l));
    }

    const questions = [...wm.questions];
    if (!wm.refer && !questions.length && nlp.suggestions?.length && !top)
      questions.push('Do you mean: ' + nlp.suggestions.map(s => s.label).join(' / ') + '?');
    if (!wm.refer && !questions.length && !Object.keys(wm.facts).length)
      questions.push('Tell me the crop and what you see on the plant.');

    const crops = Object.entries(wm.facts).filter(([k]) => k.startsWith('crop:')).sort((a, b) => b[1] - a[1]);
    const symptoms = Object.entries(wm.facts).filter(([k]) => !k.includes(':')).map(([id, cf]) => ({ id, cf }));
    const severity = !top ? null : top.cf >= 0.75 ? 'high' : top.cf >= 0.6 ? 'medium' : 'low';

    return {
      diagnoses, top, ambiguous, advice,
      warnings: [...new Set(wm.warnings)],
      refer: wm.refer, questions,
      nextQuestions: wm.refer ? [] : this._nextQuestions(wm),
      chemicalBlocked: wm.chemBlocked,
      trace: wm.trace,
      // everything the 3D bridge needs, in one object
      scene: { crop: crops[0] ? crops[0][0].slice(5) : null, symptoms, diagnosis: top ? top.id : null, severity, refer: !!wm.refer }
    };
  }
}
