import fs from 'fs';
import { NLPEngine } from './src/NLPEngine.js';
import { InferenceEngine } from './src/InferenceEngine.js';
const lex = JSON.parse(fs.readFileSync('./data/lexicon.json', 'utf8'));
const kb = JSON.parse(fs.readFileSync('./data/kb.json', 'utf8'));
const nlp = new NLPEngine(lex), inf = new InferenceEngine(kb, lex);
const r = inf.infer(nlp.analyze(process.argv[2] || 'Majani ya mahindi yanakuwa yellow na yana vidudu ndani'));
console.log(r.top, r.warnings.length, 'warning(s)');
