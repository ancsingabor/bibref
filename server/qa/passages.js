// Divides approved source sections into complete sentences that the model can
// cite by ID. When a sentence end is unclear the text is not split: a longer
// quotation is acceptable, an incomplete one is not.
const MIN_LENGTH = 60;
const ENDING = /[.?!]["'”’_)\]]*\s+/gu;
const OPENING = /^["'“‘_([]*\p{Lu}/u;
const BRACKETS = [['(', ')'], ['[', ']'], ['“', '”']];

// Abbreviations of this edition, single letters and lower-case Roman numerals.
const ABBREVIATION = new RegExp('(?<!\\p{L})(?:\\p{L}|' +
  '(?=[ivxlc])c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})|' + [
    'viz', 'etc', 'cf', 'Cf', 'seq', 'sq', 'St', 'Sts', 'Obj', 'Art', 'Arts', 'Q', 'QQ', 'Ch', 'ch', 'cap', 'lect', 'Lect', 'Vulg',
    // Books of the Bible
    'Gen', 'Ex', 'Exod', 'Lev', 'Num', 'Deut', 'Jos', 'Judg', 'Kgs', 'Par', 'Esd', 'Tob', 'Jdth', 'Esth', 'Ps', 'Prov',
    'Eccles', 'Ecclus', 'Cant', 'Wis', 'Isa', 'Is', 'Jer', 'Lam', 'Bar', 'Ezech', 'Dan', 'Mic', 'Hab', 'Zach', 'Mal', 'Mac',
    'Matt', 'Mk', 'Lk', 'Jn', 'Rom', 'Cor', 'Gal', 'Eph', 'Phil', 'Col', 'Thess', 'Tim', 'Tit', 'Heb', 'Jas', 'Pet', 'Apoc',
    // Works and authors cited by Aquinas
    'Anal', 'Post', 'Poster', 'Prior', 'Praed', 'Categ', 'Top', 'Topic', 'Metaph', 'Phys', 'Ethic', 'Eth', 'Rhet', 'Polit',
    'Gener', 'Corrup', 'Meteor', 'Anim', 'Coel', 'Div', 'Nom', 'Hier', 'Eccl', 'Trin', 'Civ', 'Conf', 'Confess', 'Enchir',
    'Lib', 'Arb', 'Doct', 'Christ', 'Serm', 'Hom', 'Ep', 'Ad', 'ad', 'Lit', 'lit', 'Moral', 'Mor', 'Orth', 'Fid', 'Consol',
    'Hebdom', 'Sent', 'Tract', 'Nat', 'Evang', 'Gent', 'Quaest', 'Octog', 'Verb', 'Dom', 'Reg', 'Isag', 'Comment', 'Dial',
    'Symb', 'Synod', 'Hilar', 'Damasc', 'Aug', 'Dion', 'Offic', 'Retract', 'Soliloq', 'Super', 'Hexaem', 'Praedest', 'Persev',
  ].join('|') + ')$', 'u');

const count = (text, char) => text.split(char).length - 1;
const open = text => BRACKETS.some(([left, right]) => count(text, left) > count(text, right)) || count(text, '"') % 2 === 1;

function split(text) {
  const parts = [];
  let start = 0;
  for (const match of text.matchAll(ENDING)) {
    const next = match.index + match[0].length;
    const sentence = text.slice(start, next).trimEnd();
    if (next >= text.length || open(sentence) || !OPENING.test(text.slice(next)) ||
        (/^\.\s/.test(match[0]) && ABBREVIATION.test(text.slice(start, match.index)))) continue;
    parts.push([start, next]);
    start = next;
  }
  parts.push([start, text.length]);
  const joined = [];
  for (const [from, to] of parts) {
    const last = joined.at(-1);
    if (last && last[1] - last[0] < MIN_LENGTH) last[1] = to;
    else joined.push([from, to]);
  }
  if (joined.length > 1 && joined.at(-1)[1] - joined.at(-1)[0] < MIN_LENGTH) joined.at(-2)[1] = joined.pop()[1];
  return joined;
}

export function articlePassages(article) {
  const prefix = article.id.split('.').slice(-2).join('');
  const passages = [];
  for (const section of article.sections) {
    let units = 0;
    let points = 0;
    // Published positions count code points; string offsets count UTF-16 units.
    const position = offset => {
      points += [...section.text.slice(units, offset)].length;
      units = offset;
      return points;
    };
    for (const [from, to] of split(section.text)) {
      const text = section.text.slice(from, to).trim();
      const start = from + section.text.slice(from, to).indexOf(text);
      passages.push({ id: prefix + '-' + (passages.length + 1), articleId: article.id, sectionId: section.id,
        start: position(start), end: position(start + text.length), text });
    }
  }
  return passages;
}

// The only passages that references in one request may resolve to.
export function offeredPassages(articles) {
  const offered = new Map();
  for (const article of articles) {
    for (const passage of articlePassages(article)) {
      if (offered.has(passage.id)) throw new Error('duplicate_passage');
      offered.set(passage.id, { ...passage, order: offered.size, article,
        section: article.sections.find(section => section.id === passage.sectionId) });
    }
  }
  return offered;
}

function view(articles, content) {
  const offered = [...offeredPassages(articles).values()];
  return articles.map(article => ({
    id: article.id, title: article.title, questionTitle: article.questionTitle,
    sections: article.sections.map(section => ({
      role: section.role, number: section.number, respondsTo: section.respondsTo, collectiveReply: section.collectiveReply,
      ...content(section, offered.filter(passage => passage.section === section)),
    })),
  }));
}

export const draftView = articles =>
  view(articles, (_section, passages) => ({ passages: passages.map(({ id, text }) => [id, text]) }));

// The verifier reads complete articles, with IDs only on cited passages.
export const verificationView = (articles, cited) => view(articles, (section, passages) => {
  const chars = [...section.text];
  const text = [];
  let run = null;
  const flush = () => {
    if (run) text.push(chars.slice(run.start, run.end).join(''));
    run = null;
  };
  for (const { id, start, end, text: quote } of passages) {
    if (cited.has(id)) {
      flush();
      text.push([id, quote]);
    } else {
      run = { start: run?.start ?? start, end };
    }
  }
  flush();
  return { text };
});
