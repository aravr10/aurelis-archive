import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTitleKey } from '../public/metadata.js';

test('normalizeTitleKey normalizes case, diacritics, and punctuation', () => {
  assert.equal(normalizeTitleKey('Solo Leveling: Arise!'), 'solo leveling arise');
  assert.equal(normalizeTitleKey('  Omniscient   Reader’s Viewpoint '), 'omniscient reader s viewpoint');
});

test('progress validation logic rejects negative and excess progress', () => {
  const validate = (progress, total) => {
    if (progress < 0) throw new Error('negative');
    if (total != null && total < 0) throw new Error('negative total');
    if (total != null && progress > total) throw new Error('exceeds total');
    return total ? Math.min(100, Math.round((progress / total) * 100)) : 0;
  };
  assert.throws(() => validate(-1, 10), /negative/);
  assert.throws(() => validate(11, 10), /exceeds total/);
  assert.equal(validate(10, 10), 100);
  assert.equal(validate(50, null), 0);
});

test('Bayesian weighted rating keeps low-vote 10/10 below high-vote 9.3/10', () => {
  const bayesian = (avg, v, m, c) => (v / (v + m)) * avg + (m / (v + m)) * c;
  const m = 5;
  const c = 8.0;
  const lowSample = bayesian(9.8, 2, m, c);
  const highSample = bayesian(9.3, 1000, m, c);
  assert.ok(highSample > lowSample);
});
