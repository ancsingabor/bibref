import { message } from './i18n.js';
import { retrieve } from './retrieval.js';
import { validateCandidate, verifiedAnswer } from './evidence.js';
import { draftView, verificationView } from './passages.js';

export function createService({ corpus, admission, provider }) {
  const version = corpus.manifest.version;
  return async function answer(request) {
    const { language, question, id } = request;
    if (!['approved', 'fixture'].includes(corpus.manifest.rightsStatus)) return { code: 'unavailable' };
    const data = { question, language };
    const packs = retrieve(question, language, corpus, articles =>
      provider.fits('generation', { ...data, articles: draftView(articles) }));
    const operation = await admission.admit(request, packs.length ? provider.stages : {});
    if (!operation.fence) return operation;
    const base = { requestId: id, language, corpusVersion: version };
    const abstention = { ...base, status: 'abstained', answer: { claims: [], limitations: [message('unsupported', language)] }, citations: [], translations: [] };
    const failed = { ...base, status: 'failed', code: 'provider_failure', message: message('provider_failure', language) };
    // The reason is recorded with the operation and never shown to the visitor.
    const finish = (payload, reason) => admission.finish(operation, payload, reason);
    const invoke = async (stage, input) => {
      const token = await admission.dispatch(operation, stage);
      if (!token) return null;
      let result;
      try {
        result = await provider.invoke(stage, input, operation.deadline);
      } catch {
        await admission.uncertain(operation, stage, token);
        return null;
      }
      if (!await admission.confirm(operation, stage, token, result.cost)) return null;
      return result;
    };

    if (!packs.length) {
      const matched = retrieve(question, language, corpus, () => true).length;
      return finish(abstention, matched ? 'size_limit' : 'no_matching_source');
    }
    const generated = await invoke('generation', { ...data, articles: draftView(packs) });
    if (!generated) return { requestId: id, status: 'uncertain', retryAfter: 2 };
    if (generated.failed) return finish(failed, generated.reason);
    const { reason, candidate, review } = validateCandidate(generated.value, packs, version, language);
    if (reason) return finish(abstention, reason);
    const cited = new Set(candidate.citations.map(citation => citation.articleId));
    const passages = new Set(review.claims.flatMap(claim => claim.passages));
    const verification = { ...data, ...review,
      articles: verificationView(packs.filter(article => cited.has(article.id)), passages) };
    if (!provider.fits('verification', verification)) return finish(abstention, 'size_limit');
    const verdict = await invoke('verification', verification);
    if (!verdict) return { requestId: id, status: 'uncertain', retryAfter: 2 };
    if (verdict.failed) return finish(failed, verdict.reason);
    return verifiedAnswer(review, language, verdict.value)
      ? finish({ ...base, status: 'answered', ...candidate })
      : finish(abstention, 'failed_verification');
  };
}
