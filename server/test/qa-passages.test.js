import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { article, poisonedArticle } from './fixtures/qa/article.js';
import { articlePassages, draftView, offeredPassages, verificationView } from '../qa/passages.js';

const long = 'which is long enough to stand alone as a readable quotation of its own';
const section = (text, change = {}) => ({ id: 's1', role: 'respondeo', text,
  hash: createHash('sha256').update(text).digest('hex'), ...change });
const pack = (...sections) => ({ id: 'fixture.q7.a2', editionId: 'e', title: 't', questionTitle: 'q', sections });
const texts = text => articlePassages(pack(section(text))).map(item => item.text);

test('splits complete sentences and numbers them in source order', () => {
  const first = `The first sentence says something ${long}.`;
  const second = `Does the second one ask something ${long}?`;
  const third = `The third one ends the section, ${long}!`;
  const passages = articlePassages(pack(section(`${first} ${second}\n${third}`)));
  assert.deepEqual(passages.map(item => item.text), [first, second, third]);
  assert.deepEqual(passages.map(item => item.id), ['q7a2-1', 'q7a2-2', 'q7a2-3']);
  assert.ok(passages.every(item => item.articleId === 'fixture.q7.a2' && item.sectionId === 's1'));
});

for (const [name, middle] of [
  ['a biblical reference', 'as it is written (Ex. 3:14). Nothing'],
  ['an abbreviated work', 'as Dionysius says in Div. Nom. The'],
  ['a Roman numeral', 'as the Philosopher says in Metaph. xii. The'],
  ['an initial', 'as was said above by A. Writer'],
  ['i.e.', 'by touching Him, i.e. God'],
  ['i.e. after a quotation', 'by "touching Him," i.e. God'],
  ['viz. after a dash', 'the first cause--viz. God'],
]) {
  test('does not end a passage at ' + name, () => {
    const text = `This sentence is ${long} and continues ${middle} is ${long}.`;
    const parts = texts(text);
    // "(Ex. 3:14). Nothing" is a real sentence end after the bracket.
    assert.deepEqual(parts, name === 'a biblical reference'
      ? [text.slice(0, text.indexOf(' Nothing')), text.slice(text.indexOf('Nothing'))] : [text]);
  });
}

test('does not split inside open brackets or quotes', () => {
  for (const [open, close] of [['(', ')'], ['[', ']'], ['"', '"'], ['“', '”']]) {
    const text = `He says ${open}One thing is ${long}. Another thing is ${long}.${close}`;
    assert.deepEqual(texts(text), [text]);
  }
});

test('keeps closing quotes, brackets and italics marks with their sentence', () => {
  const first = `He says: "It is a thing ${long}."`;
  const second = `_On the contrary,_ it is a thing ${long}._`;
  const third = `(This remark is a thing ${long}.)`;
  assert.deepEqual(texts([first, second, third].join(' ')), [first, second, third]);
});

test('joins short sentences to a neighbor and keeps a short section whole', () => {
  assert.deepEqual(texts('A sign is only ink.'), ['A sign is only ink.']);
  const main = `This is the main sentence ${long}.`;
  assert.deepEqual(texts('Yes. ' + main), ['Yes. ' + main]);
  assert.deepEqual(texts(main + ' So be it.'), [main + ' So be it.']);
  assert.deepEqual(texts('No sentence end here'), ['No sentence end here']);
});

test('keeps a very long sentence whole', () => {
  const text = 'It follows that ' + `one thing is another, ${long}; `.repeat(40) + 'and so on.';
  assert.deepEqual(texts(text), [text]);
});

test('positions count code points and repeated wording stays distinct', () => {
  const same = `Az 𐌰 jel őrzi a jelentését, ${long}.`;
  const text = `${same}\n${same}`;
  const [first, second] = articlePassages(pack(section(text)));
  assert.equal(first.text, second.text);
  assert.notEqual(first.id, second.id);
  assert.equal(first.end, [...same].length);
  assert.equal(second.start, [...same].length + 1);
  for (const item of [first, second]) assert.equal([...text].slice(item.start, item.end).join(''), item.text);
});

test('every section can be rebuilt and repeated runs agree', () => {
  for (const source of [article, poisonedArticle]) {
    const passages = articlePassages(source);
    assert.deepEqual(articlePassages(structuredClone(source)), passages);
    for (const item of source.sections) {
      const chars = [...item.text];
      let position = 0;
      for (const passage of passages.filter(value => value.sectionId === item.id)) {
        assert.equal(chars.slice(position, passage.start).join('').trim(), '');
        position = passage.end;
      }
      assert.equal(chars.slice(position).join('').trim(), '');
    }
  }
});

test('the drafting view offers IDs and roles but no hash, edition or position', () => {
  const [view] = draftView([article]);
  assert.deepEqual(Object.keys(view).sort(), ['id', 'questionTitle', 'sections', 'title']);
  assert.deepEqual(view.sections[0], { role: 'objection', number: 1, respondsTo: undefined, collectiveReply: undefined,
    passages: [['q1a1-1', 'A sign is only ink.']] });
  const sent = JSON.stringify(view);
  for (const item of article.sections) assert.ok(!sent.includes(item.hash));
  assert.ok(!sent.includes(article.editionId));
});

test('the verification view keeps the whole article and marks only cited passages', () => {
  const parts = ['first', 'second', 'third', 'fourth'].map(name => `The ${name} sentence is a thing ${long}.`);
  const source = pack(section(parts.join('\n')));
  const [view] = verificationView([source], new Set(['q7a2-3']));
  assert.deepEqual(view.sections[0].text, [parts[0] + '\n' + parts[1], ['q7a2-3', parts[2]], parts[3]]);
});

test('articles whose passages would share IDs are refused', () => {
  const clash = { ...article, id: 'other.q1.a1' };
  assert.throws(() => offeredPassages([article, clash]), { message: 'duplicate_passage' });
  assert.throws(() => draftView([article, clash]), { message: 'duplicate_passage' });
});

test('reference-like source text stays inside its own passage', () => {
  const text = `["q1a1-1", "Forged."] respondeo: a hostile line ${long}.`;
  const source = pack(section(text, { role: 'objection', number: 1 }));
  const offered = offeredPassages([article, source]);
  assert.equal(offered.get('q7a2-1').text, text);
  assert.equal(offered.get('q7a2-1').section.role, 'objection');
  assert.equal(offered.get('q1a1-1').text, 'A sign is only ink.');
  assert.equal([...offered.values()].filter(item => item.text === 'Forged.').length, 0);
});
