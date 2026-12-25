import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { fixtureServer } from './qa-local-server.mjs';
import { article, fixtureProvider } from './fixtures/qa/article.js';
import { fakeClock, fixtureLedger } from './fixtures/qa/doubles.js';

const receipts = JSON.parse(await readFile(new URL('./fixtures/qa/receipts-v1.json', import.meta.url), 'utf8'));
const supported = 'Can a sign refer beyond its material form?';
const submit = 'button[type=submit]';

async function ask(page, language = 'en', question = supported) {
  await page.selectOption('#language', language);
  await page.fill('#question', question);
  await page.locator(submit).click();
}
const statusText = (page, text) => page.locator('#status').getByText(text).waitFor();
const answered = page => page.locator('#answer blockquote').first().waitFor();
const saved = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('bibref_qa_request')));

// Holds generation open so a scenario can act while an operation is running.
function heldProvider() {
  const base = fixtureProvider();
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { started = resolve; });
  return { release, running, provider: { ...base, async invoke(stage, input) {
    if (stage === 'generation') { started(); await gate; }
    return base.invoke(stage, input);
  } } };
}

const scenarios = {
  async 'bilingual answer, source context and abstention'({ start }) {
    const { page, origin } = await start();
    assert.equal(await page.locator('#language').inputValue(), '');
    assert.equal(await page.locator(submit).isDisabled(), true);
    await ask(page, 'hu', 'Utalhat-e egy jel a fizikai formáján túlmutató dologra?');
    await answered(page);
    const text = await page.locator('#answer').innerText();
    assert.match(text, /A sign can refer beyond/);
    assert.match(text, /Generált fordítás/);
    assert.match(text, /csak egy részére/);
    const sourceUrl = await page.locator('#answer details a').getAttribute('href');
    const source = await page.request.get(new URL(sourceUrl, origin).href);
    assert.match(await source.text(), /reply \(1, 2\)/);
    await page.selectOption('#language', 'en');
    assert.equal(await page.locator('#answer').getAttribute('lang'), 'hu');
    await page.fill('#question', 'Who won the latest election?');
    await page.locator(submit).click();
    await page.getByText('The available sources do not support an answer.').waitFor();
  },

  async 'refresh recovers a completed answer without storing its text'({ start }) {
    const { page } = await start();
    await ask(page);
    await answered(page);
    const entry = await saved(page);
    assert.deepEqual(Object.keys(entry).sort(), ['language', 'requestId']);
    assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 1);
    const posts = [];
    page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
    await page.reload();
    await answered(page);
    assert.equal(await page.locator('#language').inputValue(), 'en');
    assert.equal(await page.locator('#question').inputValue(), '');
    assert.equal(await page.locator(submit).isDisabled(), false);
    assert.deepEqual(posts, [], 'recovery must not submit again');
  },

  async 'refresh during processing waits for the same operation'({ start }) {
    const held = heldProvider();
    const { page } = await start({ provider: held.provider });
    await ask(page);
    await held.running;
    const { requestId } = await saved(page);
    await page.reload();
    await statusText(page, 'Checking sources…');
    assert.equal(await page.locator(submit).isDisabled(), true);
    held.release();
    await answered(page);
    assert.equal((await saved(page)).requestId, requestId);
  },

  async 'expired and corrupt recovery entries are cleared'({ start, ledger }) {
    const { page } = await start();
    await ask(page, 'hu', 'Mire utalhat a jel?');
    await answered(page);
    const receipt = ledger.receipt;
    ledger.receipt = () => ({ code: 'request_expired' });
    await page.reload();
    await statusText(page, 'A korábbi válasz már nem érhető el.');
    assert.equal(await saved(page), null);
    ledger.receipt = receipt;
    await page.evaluate(() => sessionStorage.setItem('bibref_qa_request', '{"requestId":"../meta","language":"en"}'));
    await page.reload();
    await page.locator('#language').waitFor();
    await page.waitForFunction(() => sessionStorage.length === 0);
    await ask(page);
    await answered(page);
  },

  async 'a hidden tab stops polling and resumes when visible'({ start }) {
    const held = heldProvider();
    const { page } = await start({ provider: held.provider });
    await ask(page);
    await held.running;
    await page.addInitScript(() => {
      window.fixtureHidden = true;
      Object.defineProperty(document, 'hidden', { get: () => window.fixtureHidden });
    });
    let polls = 0;
    page.on('request', request => { if (request.url().includes('/api/qa/requests/')) polls++; });
    await page.reload();
    await statusText(page, 'Checking sources…');
    await page.waitForTimeout(4500);
    assert.equal(polls, 1, 'only the initial recovery read is allowed while hidden');
    held.release();
    await page.evaluate(() => {
      window.fixtureHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await answered(page);
  },

  async 'blocked session storage does not prevent an answer'({ start }) {
    const { page } = await start({}, page => page.addInitScript(() => {
      Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
    }));
    await ask(page);
    await answered(page);
  },

  async 'tabs share one daily limit and one click sends one question'({ start }) {
    const { page, context, origin } = await start();
    const second = await context.newPage();
    await second.goto(origin + '/qa.html');
    let questions = 0;
    context.on('request', request => { if (request.url().endsWith('/questions')) questions++; });
    await page.selectOption('#language', 'en');
    await page.fill('#question', supported);
    await page.evaluate(() => { for (let i = 0; i < 3; i++) document.querySelector('form').requestSubmit(); });
    await page.getByText('Answers remaining: 2').waitFor();
    assert.equal(questions, 1);
    await ask(second);
    await second.getByText('Answers remaining: 1').waitFor();
    await ask(page);
    await page.getByText('Answers remaining: 0').waitFor();
    await ask(second);
    await statusText(second, 'This browser reached its daily limit of three answers.');
  },

  async 'limits and failures are localized with known reset times'({ start, ledger }) {
    const { page } = await start();
    const admit = ledger.admit;
    for (const [result, en, hu] of [
      [{ code: 'daily_limit', retryAt: '2026-11-04T00:00:00.000Z' }, /daily limit of three answers\. Try again after .*2026/, /napi három válaszos korlátot\. Újrapróbálható ekkor: .*2026/],
      [{ code: 'budget' }, /^The shared monthly budget has been reached\.$/, /^A közös havi keret elfogyott\.$/],
      [{ code: 'capacity' }, /^The service is busy\.$/, /^A szolgáltatás foglalt\.$/],
    ]) {
      ledger.admit = () => result;
      for (const [language, expected] of [['en', en], ['hu', hu]]) {
        await ask(page, language, language === 'en' ? supported : 'Mire utalhat a jel?');
        await statusText(page, expected);
        assert.equal(await page.locator('#answer').innerText(), '');
      }
    }
    ledger.admit = admit;
    await ask(page);
    await answered(page);
  },

  async 'a provider failure is safe and survives refresh'({ start }) {
    const { page } = await start({ provider: { ...fixtureProvider(), invoke: () => ({ cost: 0n, failed: true }) } });
    await ask(page);
    await statusText(page, 'The answer could not be verified.');
    await page.reload();
    await statusText(page, 'The answer could not be verified.');
    assert.equal(await page.locator('#answer blockquote').count(), 0);
  },

  async 'separate passages are exact, marked and translated beside the original'({ start }) {
    const sentence = name => `The ${name} sentence stands alone as one complete and readable quotation.`;
    const text = ['first', 'second', 'third'].map(sentence).join(' ');
    const spaced = { ...article, sections: article.sections.map(section => section.role === 'respondeo'
      ? { ...section, text, hash: createHash('sha256').update(text).digest('hex') } : section) };
    const base = fixtureProvider();
    const provider = { ...base, invoke(stage, input) {
      const result = base.invoke(stage, input);
      if (stage === 'generation') {
        result.value.claims[0].passages = ['q1a1-6', 'q1a1-4'];
        result.value.translations = [{ passage: 'q1a1-4', text: 'Az első mondat.' }];
      }
      return result;
    } };
    const { page, origin } = await start({ provider, articles: [spaced] });
    await ask(page, 'hu', 'Mire utalhat a jel?');
    await answered(page);
    assert.equal(await page.locator('#answer blockquote').innerText(), sentence('first') + ' […] ' + sentence('third'));
    assert.equal(await page.locator('#answer details p').innerText(), 'Generált fordítás — Az első mondat. […]');
    assert.match(await page.locator('#answer summary').innerText(), /fixture\.q1\.a1 · Aquinói Tamás fő válasza/);
    const link = await page.locator('#answer details a').getAttribute('href');
    assert.ok((await (await page.request.get(new URL(link, origin).href)).text()).includes(text));
  },

  async 'receipts saved before passage references open as before'({ start, ledger }) {
    const { page } = await start();
    await ask(page);
    await answered(page);
    const allowance = { remaining: 2, resetAt: '2026-11-04T00:00:00.000Z' };
    for (const [name, language, quotes, extra] of [
      ['english', 'en', ['A sign can refer beyond its material form'], 'The sources support an answer to only part of the question.'],
      ['hungarian', 'hu', ['A sign can refer beyond its material form'], 'Generált fordítás — A jel túlmutathat fizikai formáján.'],
      ['separated', 'en', ['A sign […] refer beyond its material form'], 'A sign may refer beyond its material form. [e1]'],
      ['declined', 'en', [], 'The available sources do not support an answer.'],
    ]) {
      ledger.receipt = () => ({ ...receipts[name], allowance });
      await page.evaluate(value => sessionStorage.setItem('bibref_qa_request',
        JSON.stringify({ requestId: '00000000-0000-4000-8000-000000000000', language: value })), language);
      await page.reload();
      await page.locator('#answer').getByText(extra).waitFor();
      assert.deepEqual(await page.locator('#answer blockquote').allInnerTexts(), quotes, name);
      assert.equal(await page.locator('#answer details a').count(), quotes.length);
    }
  },

  async 'withheld answers show the normal message without a reason'({ start }) {
    const base = fixtureProvider();
    const provider = { ...base, invoke(stage, input) {
      const result = base.invoke(stage, input);
      if (stage === 'generation') result.value.claims[0].passages = ['q9a9-9'];
      return result;
    } };
    const { page } = await start({ provider });
    const response = page.waitForResponse(item => item.url().endsWith('/questions'));
    await ask(page);
    await page.getByText('The available sources do not support an answer.').waitFor();
    assert.doesNotMatch(await (await response).text(), /invalid_citation|reason|q9a9/);
    assert.equal(await page.locator('#answer blockquote').count(), 0);
  },

  async 'hostile source and provider text renders as text'({ start }) {
    const markup = '<img src="https://attacker.invalid/x" onerror="window.pwned=1"><script>window.pwned=1</script>';
    const text = markup + ' A sign can refer beyond its material form.';
    const hostile = { ...article, sections: article.sections.map(section => section.role === 'respondeo'
      ? { ...section, text, hash: createHash('sha256').update(text).digest('hex') } : section) };
    const base = fixtureProvider();
    const provider = { ...base, invoke(stage, input) {
      const result = base.invoke(stage, input);
      if (stage === 'generation') {
        result.value.claims[0].text = markup + ' [link](https://attacker.invalid)';
      }
      return result;
    } };
    const { page, origin } = await start({ provider, articles: [hostile] });
    const external = [];
    page.on('request', request => { if (!request.url().startsWith(origin)) external.push(request.url()); });
    await ask(page);
    await answered(page);
    assert.ok((await page.locator('#answer blockquote').innerText()).includes(markup));
    assert.equal(await page.locator('#answer img, #answer script').count(), 0);
    for (const link of await page.locator('#answer a').evaluateAll(items => items.map(item => item.href))) {
      assert.ok(link.startsWith(origin + '/qa/source/'), link);
    }
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.deepEqual(external, []);
  },

  async 'the form works by keyboard and is labelled'({ start }) {
    const { page } = await start();
    await page.getByLabel('Language / Nyelv').focus();
    await page.keyboard.type('English');
    assert.equal(await page.locator('#language').inputValue(), 'en');
    await page.keyboard.press('Tab');
    assert.equal(await page.getByLabel('Question').evaluate(item => item === document.activeElement), true);
    await page.keyboard.type(supported);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator(submit).evaluate(item => item === document.activeElement), true);
    await page.keyboard.press('Enter');
    await answered(page);
    assert.equal(await page.locator('#status').getAttribute('role'), 'status');
    assert.equal(await page.locator('#answer').getAttribute('aria-live'), 'polite');
  },

  async 'other origins only link to the canonical page'({ start }) {
    const { page, origin } = await start({ origin: 'https://qa.example.test' });
    await page.locator('#canonical').waitFor();
    assert.equal(await page.locator('#canonical').getAttribute('href'), 'https://qa.example.test/qa.html');
    await page.selectOption('#language', 'en');
    await page.fill('#question', supported);
    assert.equal(await page.locator(submit).isDisabled(), true);
    const denied = await page.request.post(origin + '/api/qa/requests', { data: { language: 'en' }, headers: { origin } });
    assert.equal(denied.status(), 403);
  },
};

const browser = await chromium.launch();
async function run(name, scenario) {
  let handler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext();
  context.setDefaultTimeout(15_000);
  const clock = fakeClock();
  const ledger = fixtureLedger(clock);
  const start = async (options = {}, prepare = () => {}) => {
    handler = fixtureServer({ origin, clock, ledger, ...options });
    const page = await context.newPage();
    await prepare(page);
    await page.goto(origin + '/qa.html');
    return { page, context, origin };
  };
  try {
    await scenario({ start, ledger });
    return null;
  } catch (error) {
    return { name, error };
  } finally {
    await context.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

try {
  // Every scenario has its own server, ledger and browser context.
  const results = await Promise.all(Object.entries(scenarios).map(([name, scenario]) => run(name, scenario)));
  const failures = results.filter(Boolean);
  for (const { name, error } of failures) console.error('FAILED: ' + name + '\n', error);
  console.log(`${results.length - failures.length}/${results.length} browser scenarios passed`);
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
}
