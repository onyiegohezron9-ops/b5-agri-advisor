// main.js - loads data, wires NLPEngine + InferenceEngine to the A-Frame scene. Place in src/.
import { NLPEngine } from './NLPEngine.js';
import { InferenceEngine } from './InferenceEngine.js';

const [lexicon, kb] = await Promise.all([
  fetch('./data/lexicon.json').then(r => r.json()),
  fetch('./data/kb.json').then(r => r.json())
]);
const nlp = new NLPEngine(lexicon);
const inference = new InferenceEngine(kb, lexicon);
const scene = document.querySelector('a-scene');

function run(text) {
  if (!text.trim()) return;
  const parsed = nlp.analyze(text);
  const result = inference.infer(parsed);
  console.log('NLP:', parsed, 'RESULT:', result);          // handy for the viva
  scene.emit('advisor-result', { parsed, result });
}
window.runAdvisor = run;

const PRESETS = [
  'Majani ya mahindi yanakuwa yellow na yana vidudu ndani',
  'maize dead heart streaks and stunted',
  'kahawa yangu matunda yana madoa meusi na yanaanguka',
  'nyanya majani yana madoa meusi majimaji na ukungu mweupe',
  'viazi vinaoza na majani yana madoa meusi, ukungu mweupe chini',
  'mango tree has black spots'
];

const input = document.getElementById('q');
document.getElementById('go').onclick = () => run(input.value);
input.addEventListener('keydown', e => { if (e.key === 'Enter') run(input.value); });
const box = document.getElementById('presets');
PRESETS.forEach((p, i) => {
  const b = document.createElement('button');
  b.textContent = `Example ${i + 1}`;
  b.title = p;
  b.onclick = () => { input.value = p; run(p); };
  box.appendChild(b);
});

if (scene.hasLoaded) run(PRESETS[0]);
else scene.addEventListener('loaded', () => run(PRESETS[0]));
