'use strict';
/** Anything somebody asks to be told about: a company, a road, a person. */
const { HINDI, HOUR } = require('./rank');

const plain = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const clean = list => [...new Map((Array.isArray(list) ? list : []).filter(w => typeof w === 'string').map(w => w.replace(/[\p{C},]+/gu, ' ').replace(/\s+/g, ' ').trim()).filter(w => w.length >= 2 && w.length <= 40 && /[\p{L}\p{N}]/u.test(w)).map(w => [plain(w), w])).values()].slice(0, 10);

/** Every word of it, each a whole word. "AI" is not in "Air India". */
function finder(term) {
  const parts = (plain(term).match(/[\p{L}\p{M}\p{N}]+/gu) || []).map(w => new RegExp('(?<![\\p{L}\\p{M}\\p{N}])' + w + (w.length > 3 ? '(?:s|es)?' : '') + '(?![\\p{L}\\p{M}\\p{N}])', 'u'));
  return text => parts.length > 0 && parts.every(p => p.test(text));
}

// Bhaskar's address is its story in English, so "metro" finds it there too.
const headline = i => plain(i.title + (HINDI.test(i.title) ? ' ' + String(i.url).split('/').pop().replace(/[-.]/g, ' ') : ''));
const inTitle = (story, has) => story.items.some(i => has(headline(i)));
const inText = (story, has) => story.items.some(i => has(headline(i) + ' ' + plain(i.about || '')));

/** The first of these words that is in a headline of this story. */
const because = (story, words) => words.find(w => inTitle(story, finder(w))) || null;
const isFresh = (story, now) => now - story.first < 3 * HOUR;

function search(all, term) {
  const has = finder(term), rank = s => (inTitle(s, has) ? 2 : inText(s, has) ? 1 : 0);
  return all.map(s => [rank(s), s]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || b[1].latest - a[1].latest).map(x => x[1]);
}

module.exports = { clean, because, isFresh, search };
