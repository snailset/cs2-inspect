import assert from 'node:assert/strict';
import { locateWear, randomWear, stickerId } from '../runtime/web/editor.js';

const boundaries = [
  [0, 0.01, 0.02, 0.03, 0.04],
  [0.07, 0.08, 0.09, 0.1, 0.11],
  [0.15, 0.18, 0.21, 0.24, 0.27],
  [0.38, 0.39, 0.4, 0.41, 0.42],
  [0.45, 0.5, 0.63, 0.76, 0.9],
];
for (const [grade, bands] of boundaries.entries()) {
  for (const [band, edge] of bands.entries()) {
    assert.deepEqual(locateWear(edge), { grade, band });
    const wear = randomWear(grade, band);
    assert.match(wear, /^\d\.\d{4}$/);
    assert.deepEqual(locateWear(Number(wear)), { grade, band });
  }
}
assert.deepEqual(locateWear(1), { grade: 4, band: 4 });
for (const wear of [-0.001, 1.0001, NaN]) assert.equal(locateWear(wear), null);

const labels = new Map([[123, '123 · 示例贴纸']]);
assert.equal(stickerId('', labels), 0);
assert.equal(stickerId('0', labels), 0);
assert.equal(stickerId('123', labels), 123);
assert.equal(stickerId('123 · 示例贴纸', labels), 123);
for (const invalid of ['示例', '123 · 其他', '124', '1.23', '-1']) {
  assert.throws(() => stickerId(invalid, labels), /贴纸/);
}
console.log('Editor wear boundaries, four-decimal random selection and sticker validation passed.');
