import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSites, getSite } from '../src/config.js';
import { findModelNames, captionCandidates, searchQuery, tokenize } from '../src/lib/text-match.js';
import { modelNamesFromProducts } from '../src/lib/model-names.js';

const site = getSite(loadSites({}), 'shop');

test('a model name written next to a product word is found', () => {
  assert.deepEqual(findModelNames('What is the price of the Atlas chair?', site), ['atlas']);
});

test('names are matched case-insensitively and only once', () => {
  assert.deepEqual(findModelNames('ATLAS atlas Atlas desk', site), ['atlas']);
});

test('a strong name is accepted in a short message', () => {
  assert.deepEqual(findModelNames('birch price', site), ['birch']);
});

test('a strong name of five letters or more is accepted in a long message', () => {
  assert.deepEqual(findModelNames('hello I saw cedar yesterday while I was shopping around', site), ['cedar']);
});

test('a short name is ignored in a long message unless a product word is next to it', () => {
  assert.deepEqual(findModelNames('I was thinking about this elm for quite a while', site), []);
  assert.deepEqual(findModelNames('I was thinking about the elm cabinet for quite a while', site), ['elm']);
});

test('a weak name needs a product word, even in a short message', () => {
  assert.deepEqual(findModelNames('delta price', site), []);
  assert.deepEqual(findModelNames('delta chair price', site), ['delta']);
});

test('names that are not in the dictionary are ignored', () => {
  assert.deepEqual(findModelNames('Do you have the zebra chair', site), []);
});

test('the limit applies', () => {
  assert.equal(findModelNames('atlas chair birch table cedar sofa', site, 2).length, 2);
});

test('empty input gives no matches', () => {
  assert.deepEqual(findModelNames('', site), []);
  assert.deepEqual(findModelNames(null, site), []);
});

test('tokenize splits on punctuation and keeps unicode letters', () => {
  assert.deepEqual(tokenize('Atlas, chair! Café-bar'), ['atlas', 'chair', 'café', 'bar']);
});

test('caption candidates list dictionary names first, then capitalized words', () => {
  const caption = 'New collection | Fjord armchair with Ferro legs #office';
  assert.deepEqual(captionCandidates(caption, site), ['fjord', 'ferro']);
});

test('caption candidates skip stopwords and short words', () => {
  assert.deepEqual(captionCandidates('New Series Now Available. Go to Ab', site), []);
});

test('search query takes the first word of a model written in an image', () => {
  assert.equal(searchQuery('Atlas X 54'), 'atlas');
  assert.equal(searchQuery('A'), null);
  assert.equal(searchQuery(''), null);
});

test('model names can be derived from catalog products', () => {
  const names = modelNamesFromProducts([
    { name: 'Atlas Executive Chair' },
    { name: 'Birch Meeting Table' },
    { name: 'atlas Lounge' },
    { name: '12 Pack' },
    { name: 'XL' },
  ]);
  assert.deepEqual(names, ['atlas', 'birch']);
});
