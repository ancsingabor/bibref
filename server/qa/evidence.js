import { createHash } from 'node:crypto';
import { message } from './i18n.js';
import { offeredPassages } from './passages.js';

const roles = new Set(['objection', 'sed_contra', 'respondeo', 'reply']);
const digest = value => createHash('sha256').update(value).digest('hex');
const prose = value => typeof value === 'string' && value.trim() && value.length <= 6000;
const bounded = (value, max) => Array.isArray(value) && value.length <= max;
const invalid = { reason: 'invalid_citation' };

const intact = ({ article, section }) => roles.has(section.role) && digest(section.text) === section.hash &&
  article.sections.some(item => item.role === 'respondeo');
const follows = (previous, passage) => passage.order === previous?.order + 1;

function quotation(id, passages, version) {
  const [{ article, section }] = passages;
  const chars = [...section.text];
  const spans = [];
  passages.forEach((passage, index) => {
    if (follows(passages[index - 1], passage)) spans.at(-1).end = passage.end;
    else spans.push({ start: passage.start, end: passage.end });
  });
  return {
    id, articleId: article.id, editionId: article.editionId,
    sectionId: section.id, sectionRole: section.role, number: section.number,
    respondsTo: section.respondsTo, collectiveReply: section.collectiveReply,
    spans: spans.map(({ start, end }) => ({ start, end, text: chars.slice(start, end).join('') })),
    sourceLanguage: article.sourceLanguage ?? 'en',
    articleUrl: '/qa/source/' + encodeURIComponent(version) + '/' + encodeURIComponent(article.id),
  };
}

// Joins the translated passages of one quotation and marks everything left out.
function translation(passages, translated) {
  const parts = [];
  const omit = () => { if (parts.at(-1) !== '[…]') parts.push('[…]'); };
  passages.forEach((passage, index) => {
    if (index && !follows(passages[index - 1], passage)) omit();
    if (translated.has(passage.id)) parts.push(translated.get(passage.id));
    else omit();
  });
  return parts.join(' ');
}

// Resolves the model's passage references. Any invalid item rejects the whole
// draft; nothing is corrected. `candidate` is for the visitor, `review` for the verifier.
export function validateCandidate(draft, articles, version, language) {
  if (Array.isArray(draft?.claims) && !draft.claims.length) return { reason: 'empty_draft' };
  if (!bounded(draft?.claims, 6) || !bounded(draft.translations, 3) || typeof draft.partial !== 'boolean') return invalid;
  const offered = offeredPassages(articles);
  const citations = new Map();
  const cited = new Set();
  const claims = [];
  const review = [];
  for (const claim of draft.claims) {
    if (!prose(claim?.text) || !['attribution', 'synthesis'].includes(claim.kind) ||
        !bounded(claim.passages, 6) || !claim.passages.length) return invalid;
    const passages = [...new Set(claim.passages)].map(id => offered.get(id));
    if (passages.some(passage => !passage || !intact(passage)) ||
        !passages.some(({ section }) => ['respondeo', 'reply'].includes(section.role))) return invalid;
    if (passages.some(({ article, section }) => section.role === 'objection' && !passages.some(reply =>
      reply.article === article && reply.section.role === 'reply' && reply.section.respondsTo?.includes(section.number)))) return invalid;
    passages.sort((a, b) => a.order - b.order);
    const used = [];
    for (const section of new Set(passages.map(passage => passage.section))) {
      const group = passages.filter(passage => passage.section === section);
      const key = group.map(passage => passage.id).join(' ');
      if (!citations.has(key)) citations.set(key, { id: 'e' + (citations.size + 1), passages: group });
      used.push(citations.get(key).id);
    }
    passages.forEach(passage => cited.add(passage.id));
    const id = 'c' + (claims.length + 1);
    claims.push({ id, text: claim.text, kind: claim.kind, citations: used });
    review.push({ id, text: claim.text, kind: claim.kind, passages: passages.map(passage => passage.id) });
  }
  if (citations.size > 12) return invalid;
  const translated = new Map();
  for (const item of draft.translations) {
    if (!cited.has(item?.passage) || translated.has(item.passage) || !prose(item.text)) return invalid;
    translated.set(item.passage, item.text);
  }
  const groups = [...citations.values()];
  return {
    candidate: {
      language,
      answer: { claims, limitations: draft.partial ? [message('partial', language)] : [] },
      citations: groups.map(({ id, passages }) => quotation(id, passages, version)),
      translations: groups.filter(({ passages }) => passages.some(passage => translated.has(passage.id)))
        .map(({ id, passages }) => ({ citationId: id, text: translation(passages, translated), language, kind: 'generated_translation' })),
    },
    review: { claims: review, translations: [...translated].map(([passage, text]) => ({ passage, text })) },
  };
}

export function verifiedAnswer(review, language, verdict) {
  if (!review.claims.length || verdict?.language !== language) return false;
  const complete = (actual, expected, key, flag) => Array.isArray(actual) && actual.length === expected.length &&
    expected.every(item => actual.some(check => check?.[key] === item[key] &&
      check.verdict === 'supported' && check[flag] === true));
  return complete(verdict.claims, review.claims, 'id', 'roleCorrect') &&
    complete(verdict.translations, review.translations, 'passage', 'faithful');
}
