/* components.js - classic script (uses the global AFRAME). Place in src/. */
(function () {
  const mk = (tag, attrs = {}, parent) => {
    const e = document.createElement(tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };

  // ---------- Floating diegetic text panel (used for the XAI HUD) ----------
  AFRAME.registerComponent('text-panel', {
    schema: { title: { default: '' }, body: { default: '' }, w: { default: 2 }, h: { default: 1.6 }, color: { default: '#d8f5e0' }, accent: { default: '#7CFFB2' } },
    init() {
      this.bg = mk('a-plane', {}, this.el);
      this.t = mk('a-text', {}, this.el);
      this.b = mk('a-text', {}, this.el);
    },
    update() {
      const d = this.data, x = -d.w / 2 + 0.06;
      this.bg.setAttribute('width', d.w);
      this.bg.setAttribute('height', d.h);
      this.bg.setAttribute('material', 'color: #0b1d17; opacity: 0.88; shader: flat; side: double');
      const style = (el, value, y, color, wrap) => {
        el.setAttribute('value', value);
        el.setAttribute('position', `${x} ${y} 0.01`);
        el.setAttribute('anchor', 'left');
        el.setAttribute('align', 'left');
        el.setAttribute('baseline', 'top');
        el.setAttribute('width', d.w - 0.12);
        el.setAttribute('wrap-count', wrap);
        el.setAttribute('color', color);
      };
      style(this.t, d.title, d.h / 2 - 0.06, d.accent, 34);
      style(this.b, d.body, d.h / 2 - 0.2, d.color, 52);
    }
  });

  // ---------- 3D crop specimen: symptoms drive its appearance ----------
  const CROPS = {
    maize: { H: 1.8, fruit: 'cob' }, coffee: { H: 1.0, fruit: 'berry' }, potato: { H: 0.8, fruit: 'tuber' },
    tomato: { H: 0.9, fruit: 'tomato' }, beans: { H: 0.6, fruit: 'pod' }
  };

  AFRAME.registerComponent('crop-specimen', {
    schema: { crop: { default: '' }, symptoms: { default: '' } },
    update() {
      const el = this.el;
      while (el.firstChild) el.removeChild(el.firstChild);
      const crop = this.data.crop;
      const S = new Set(this.data.symptoms.split(',').filter(Boolean));
      const has = s => S.has(s);
      mk('a-circle', { radius: 0.9, rotation: '-90 0 0', position: '0 0.01 0', color: '#4a3320' }, el);
      if (!crop) {
        mk('a-text', { value: 'Type a crop and its symptoms', align: 'center', position: '0 1 0', width: 3, color: '#9ccfae' }, el);
        return;
      }
      const cfg = CROPS[crop] || { H: 0.9, fruit: null };
      const H = cfg.H, dead = has('plant_death');
      const plant = mk('a-entity', { scale: has('plant_stunting') ? '0.6 0.6 0.6' : '1 1 1' }, el);
      const leafColor = dead ? '#6b5a3a' : has('leaf_yellowing') ? '#d8c926' : has('leaf_drying_edges') ? '#a9772a' : '#3f9b3f';
      const tilt = (has('leaf_wilting') || dead) ? -60 : -12;

      mk('a-cylinder', { radius: 0.04, height: H, position: `0 ${H / 2} 0`, color: has('stem_rot') ? '#4a3a2a' : '#5b8a3a' }, plant);

      for (let i = 0; i < 6; i++) {
        const pivot = mk('a-entity', { position: `0 ${H * (0.3 + 0.12 * i)} 0`, rotation: `0 ${i * 60} 0` }, plant);
        const leaf = mk('a-box', { width: 0.7, height: 0.02, depth: 0.2, position: '0.38 0 0', rotation: `0 0 ${tilt}`, color: leafColor }, pivot);
        const dots = (color, y, r) => { for (let j = 0; j < 3; j++) mk('a-sphere', { radius: r, color, position: `${-0.2 + 0.2 * j} ${y} ${j % 2 ? 0.05 : -0.05}` }, leaf); };
        if (has('leaf_spots_dark') || has('water_soaked')) dots('#1a1208', 0.015, 0.03);
        if (has('leaf_holes')) dots('#0b1d17', 0, 0.035);
        if (has('white_mold')) dots('#ffffff', -0.015, 0.03);
        if (has('leaf_streaking')) mk('a-box', { width: 0.6, height: 0.005, depth: 0.015, color: '#e6ee9c', position: '0 0.012 0' }, leaf);
      }

      if (has('larvae_present'))
        for (let j = 0; j < 3; j++) mk('a-sphere', { radius: 0.04, color: '#9be34a', scale: '2 1 1', position: `${-0.1 + 0.1 * j} ${H * 0.95} ${0.05 * j}` }, plant);
      if (has('frass_present'))
        for (let j = 0; j < 4; j++) mk('a-sphere', { radius: 0.015, color: '#8a6a3a', position: `${-0.06 + 0.04 * j} ${H * 0.9} 0.06` }, plant);
      if (has('dead_heart') || has('whorl_damage'))
        mk('a-cylinder', { radius: 0.05, height: 0.25, position: `0 ${H} 0`, color: '#3a2a1a' }, plant);

      switch (cfg.fruit) {
        case 'cob':
          mk('a-cylinder', { radius: 0.08, height: 0.35, position: `0.1 ${H * 0.55} 0.08`, rotation: '0 0 20', color: has('cob_damage') ? '#5a3a1a' : '#e8c84a' }, plant); break;
        case 'berry':
          for (let k = 0; k < 8; k++) {
            const dropped = has('berry_drop') && k % 2;
            mk('a-sphere', {
              radius: 0.05, color: has('berry_spots_dark') ? '#1b1b1b' : '#c0392b',
              position: dropped ? `${-0.5 + 0.15 * k} 0.05 0.4` : `${0.15 * Math.cos(k)} ${H * (0.4 + 0.05 * k)} ${0.15 * Math.sin(k)}`
            }, plant);
          } break;
        case 'tuber':
          for (let k = 0; k < 3; k++) mk('a-sphere', { radius: 0.1, scale: '1.3 1 1', position: `${-0.35 + 0.35 * k} 0.08 0.5`, color: has('tuber_rot') ? '#3b2a1c' : '#b8864a' }, plant); break;
        case 'tomato':
          for (let k = 0; k < 3; k++) mk('a-sphere', { radius: 0.07, position: `${0.12 * (k - 1)} ${H * (0.4 + 0.1 * k)} 0.12`, color: '#e53935' }, plant); break;
        case 'pod':
          for (let k = 0; k < 4; k++) mk('a-cylinder', { radius: 0.015, height: 0.18, position: `${0.08 * (k - 1.5)} ${H * 0.5} 0.1`, color: '#7cb342' }, plant); break;
      }
      mk('a-text', { value: crop.toUpperCase(), align: 'center', position: `0 ${H + 0.35} 0`, width: 2.5, color: '#7CFFB2' }, el);
    }
  });

  // ---------- Bridge: advisor-result event -> panels, specimen, beacon ----------
  const BEACON = { high: '#e53935', medium: '#fbc02d', low: '#cddc39', none: '#9e9e9e' };

  AFRAME.registerComponent('advisor-bridge', {
    init() { this.el.addEventListener('advisor-result', e => this.render(e.detail)); },
    render({ parsed, result }) {
      const $ = id => document.getElementById(id);
      const set = (id, body) => $(id).setAttribute('text-panel', 'body', body);

      set('p-input', '> ' + parsed.input);

      const toks = parsed.tokens.slice(0, 40).map(t => `${t.norm}/${t.tag}`).join('  ');
      const ents = parsed.entities.slice(0, 10)
        .map(e => `${e.negated ? 'NOT ' : ''}${e.kind}:${e.id} [${e.lang}, ${e.method}, cf ${e.cf}]`).join('\n');
      set('p-nlp', `TOKENS / TAGS\n${toks}\n\nENTITIES (NER)\n${ents || '(none)'}\n\nNEGATED: ${parsed.negated.join(', ') || '-'}`);

      const trace = result.trace.slice(0, 9)
        .map(t => `${t.rule}: ${t.detail}\n   conflict set [${t.conflictSet.join(', ')}] won by ${t.resolvedBy}`).join('\n');
      const ranked = result.diagnoses.slice(0, 4).map(d => `${d.name}  CF ${d.cf}`).join('\n');
      set('p-trace', `${trace || '(no rules fired)'}\n\nRANKED DIAGNOSES\n${ranked || '-'}`);

      const top = result.top;
      const lines = [];
      if (top) lines.push(`${top.name}   CF ${top.cf}${result.ambiguous ? '   (close call)' : ''}`, '', 'TREATMENT:', ...result.advice.map(a => '- ' + a));
      if (result.refer) lines.push(result.refer);
      result.warnings.forEach(w => lines.push('', '! ' + w));
      result.questions.forEach(q => lines.push('', '? ' + q));
      result.nextQuestions.forEach(q => lines.push('? Do you also see: ' + q.label));
      set('p-board', lines.join('\n') || 'No diagnosis yet.');

      $('beacon').setAttribute('color', BEACON[result.scene.severity || 'none']);
      $('specimen').setAttribute('crop-specimen', {
        crop: result.scene.crop || '',
        symptoms: result.scene.symptoms.map(s => s.id).join(',')
      });
    }
  });
})();
