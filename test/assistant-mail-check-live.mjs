import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { openCdpObserver } from './helpers/cdp-observer.mjs';
import { watchdog } from './watchdog.mjs';

const accounts = [
  { id: 'check-gmail', provider: 'gmail', label: 'Testkonto Gmail', email: 'gmail@example.test', url: 'https://mail.google.com/mail/u/0/', enabled: true },
  { id: 'check-outlook', provider: 'outlook', label: 'Testkonto Outlook', email: 'outlook@example.test', url: 'https://outlook.office.com/mail/', enabled: true },
];
const enabled = new WeakSet();
const matches = {
  gmailTodo: 'mail-check-gmail-todo',
  outlookTodo: 'mail-check-outlook-todo',
  gmailDone: 'mail-check-gmail-done',
  outlookDone: 'mail-check-outlook-done',
};
const resultDetail = 'Den här sammanfattningen hämtas först när sökträffen öppnas.';

function listItem(id, accountId, title, sender, status = 'open') {
  return {
    id, revision: 0, accountId, threadId: id, kind: 'information', title, sender, status, priority: 3,
    summary: id === matches.gmailTodo ? resultDetail : 'Sparad sammanfattning.',
    reason: 'Sparat för kännedom.', sourceUrl: `https://example.test/${id}`,
    sources: [{ observationId: id, quote: 'Isolerat underlag.' }], updatedAt: '2026-11-30T09:00:00.000Z',
  };
}

// Only the isolated host advances the clocked work. The real panel sends start, stop,
// resume and open, and has to pick up every progress update through its normal poll.
export function assistantMailCheckFixtureCommand(workspace, operation, input) {
  if (operation === 'history' && input.action === 'fixture-mail-check-enable') {
    enabled.add(workspace);
    workspace.settings = { ...workspace.settings, accounts, timezone: 'Europe/Stockholm' };
    delete workspace.current;
    delete workspace.openedUnanswered;
    delete workspace.mailRows;
    delete workspace.itemPage;
    workspace.history = [];
    workspace.items = [];
    workspace.lastChecks = {};
    workspace.opens = [];
    return true;
  }
  if (!enabled.has(workspace)) return false;
  const run = workspace.current;
  const now = new Date().toISOString();
  const activity = (stage, reviewedThreads, accountId, area) => ({
    stage, reviewedThreads, updatedAt: now, message: 'Pågående isolerad mejlkontroll.',
    ...(accountId ? { accountId } : {}), ...(area ? { area } : {}),
  });
  if (operation === 'start' && input.task === 'check-mail') {
    if (run) assert.equal(run.coverage[0].mail?.limitReached, true, 'only a check at its limit should start over');
    workspace.current = {
      id: 'mail-check-start', task: 'check-mail', label: 'Kolla mina mejl', externalEffect: 'none',
      status: 'running', startedAt: now, updatedAt: now, message: 'Startar kontrollen.', summary: '',
      coverage: accounts.map(account => ({ accountId: account.id, status: 'pending', message: 'Väntar på kontroll.' })),
      activity: activity('opening', 0),
    };
  } else if (operation === 'stop') {
    assert.equal(run.status, 'running');
    run.status = 'paused';
    run.updatedAt = now;
  } else if (operation === 'resume') {
    assert.ok(['paused', 'review'].includes(run.status));
    if (input.runId) assert.equal(input.runId, run.id);
    const accountId = run.status === 'paused' ? accounts[0].id : accounts[1].id;
    workspace.history.unshift(run);
    workspace.current = {
      ...run, id: `mail-check-resume-${workspace.history.length}`, resumedFrom: run.id,
      status: 'running', startedAt: now, updatedAt: now,
      coverage: run.coverage.map(entry => entry.accountId === accountId ? { accountId, status: 'checking', message: 'Kontrolleras.' } : entry),
      activity: activity('reading', run.activity.reviewedThreads, accountId, 'inbox'),
    };
  } else if (operation === 'history' && input.action === 'fixture-mail-check-progress') {
    assert.equal(run.status, 'running');
    const accountId = accounts[0].id;
    run.coverage[0] = { accountId, status: 'checking', message: 'Kontrolleras.' };
    run.activity = activity('reading', Number(input.threads), accountId, input.area);
    run.updatedAt = now;
  } else if (operation === 'history' && input.action === 'fixture-mail-check-finish') {
    assert.equal(run.status, 'running');
    const login = input.login === 'true';
    run.status = 'review';
    run.updatedAt = now;
    run.activity = activity('complete', run.activity.reviewedThreads);
    run.coverage = [
      { accountId: accounts[0].id, status: 'checked', message: 'Inkorgen har kontrollerats.', checkedAt: now,
        mail: { remaining: 0, undated: 2, unreadAttachments: 0, unreadFolders: [], inventory: 'rows' } },
      login ? { accountId: accounts[1].id, status: 'login', message: 'Inloggningen har gått ut.' }
        : { accountId: accounts[1].id, status: 'checked', message: 'Inkorgen har kontrollerats.', checkedAt: now },
    ];
    if (input.limit === 'true') {
      run.coverage[0].status = 'partial';
      Object.assign(run.coverage[0].mail, { remaining: 5, limitReached: true });
    }
    run.canContinue = login || input.limit === 'true';
  } else if (operation === 'history' && input.action === 'fixture-mail-check-seed-list') {
    const [gmail, outlook] = accounts;
    workspace.items = [
      // Att göra groups actionable rows before ordinary information. Keep
      // the matching reply on page two in both the host and the rendered list.
      ...Array.from({ length: 10 }, (_, index) => ({
        ...listItem(`mail-check-first-${index}`, gmail.id, `Sparat utskick ${index + 1}`, 'Nyheter <news@example.test>'), priority: 1,
      })),
      { ...listItem(matches.gmailTodo, gmail.id, 'Årsrapport för granskning', 'Ekonomi <economy@example.test>'),
        kind: 'reply', draft: 'Här är ett testutkast.', recipient: 'economy@example.test' },
      listItem(matches.outlookTodo, outlook.id, 'Underlag från Outlook', 'Årsrapport <reports@example.test>'),
      listItem(matches.gmailDone, gmail.id, 'Klart underlag från Gmail', 'Årsrapport <reports@example.test>', 'dismissed'),
      listItem(matches.outlookDone, outlook.id, 'Arkiverad årsrapport', 'Ekonomi <economy@example.test>', 'dismissed'),
    ];
    workspace.mailRows = workspace.items.map(({ id, revision, accountId, kind, title, sender, status, priority }) => ({ id, revision, accountId, kind, title, sender, status, priority }));
    delete workspace.itemPage;
  } else return false;
  return true;
}

async function runMailCheckTest() {
  const endpoint = new URL(process.argv[2] ?? '');
  assert.equal(endpoint.protocol, 'ws:');
  assert.equal(endpoint.hostname, '127.0.0.1');
  const { background } = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  const { rpc, socket } = await openCdpObserver(endpoint, { timeoutMs: 10000, timeoutMessage: method => `CDP ${method} timed out`, handshakeTimeout: 5000 });
  let targetId, sessionId, cleanupPromise;
  const cleanup = () => cleanupPromise ??= (async () => {
    if (targetId) await rpc('Target.closeTarget', { targetId }).catch(() => {});
    socket.close();
  })();
  const stop = watchdog(cleanup);
  const ui = async expression => {
    const reply = await rpc('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  const until = async (probe, expected, description) => {
    const deadline = Date.now() + 10000;
    let observed;
    do {
      observed = await probe();
      if (expected(observed)) return observed;
      await sleep(100);
    } while (Date.now() < deadline);
    assert.fail(`Timed out waiting for ${description}. Observed ${JSON.stringify(observed)}`);
  };
  const command = async (operation, input = {}) => {
    const request = { type: 'panel-command', command: { action: 'module', moduleId: 'assistant-fixture', operation, input } };
    const reply = await ui(`chrome.runtime.sendMessage(${JSON.stringify(request)})`);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.result;
  };
  const setFixture = (action, input = {}) => command('history', { action: `fixture-mail-check-${action}`, ...input });
  const current = async () => (await command('status')).assistant.current;
  const card = '[data-module-id="assistant-fixture"]';
  const inbox = `${card} .assistant-mail-inbox`;
  const visible = "element => !!element && element.getClientRects().length > 0 && !element.closest('[hidden]')";
  const snapshot = () => ui(`(() => {
    const inbox = document.querySelector(${JSON.stringify(inbox)});
    const visible = ${visible};
    if (!visible(inbox)) return {};
    const read = selector => {
      const element = inbox.querySelector(selector);
      return visible(element) ? element.textContent.trim() : '';
    };
    return {
      sentence: read('.assistant-mail-status-sentence'),
      stage: read('.assistant-mail-status-stage'),
      stageLive: inbox.querySelector('.assistant-mail-status-stage')?.getAttribute('aria-live'),
      count: read('.assistant-mail-status-threads'),
      coverage: read('.assistant-mail-coverage-summary'),
      actions: [...inbox.querySelectorAll('button.primary:not(:disabled)')].filter(visible).map(button => button.textContent.trim()),
      alerts: [...inbox.querySelectorAll('.assistant-mail-alert')].filter(visible).map(row => [row.dataset.alertAccount, row.textContent.trim()]),
    };
  })()`);
  const waitFor = (expected, description) => until(snapshot, expected, description);
  const button = label => `[...document.querySelectorAll(${JSON.stringify(`${inbox} button`)})]
    .find(button => !button.disabled && (${visible})(button) && button.textContent.trim() === ${JSON.stringify(label)})`;
  const keyboard = async (key, code) => {
    const input = { key, code: key, windowsVirtualKeyCode: code };
    // Chromium activates a focused button on Enter's keypress, which a raw keydown omits.
    const down = key === 'Enter' ? { type: 'keyDown', text: '\r' } : { type: 'rawKeyDown' };
    await rpc('Input.dispatchKeyEvent', { ...input, ...down }, sessionId);
    await rpc('Input.dispatchKeyEvent', { ...input, type: 'keyUp' }, sessionId);
  };
  const tabTo = async label => {
    assert.ok(await ui(`!!(${button(label)})`), `${label} is visible and enabled`);
    for (let step = 0; step < 30; step++) {
      await keyboard('Tab', 9);
      if (await ui(`document.activeElement === (${button(label)})`)) return;
    }
    assert.fail(`${label} was not reachable with Tab`);
  };
  const press = async label => {
    if (!await ui(`document.activeElement === (${button(label)})`)) await tabTo(label);
    await keyboard('Enter', 13);
  };
  const hasPrimary = label => state => state.actions?.includes(label);
  const passed = name => console.log(`  ✓ ${name}`);

  try {
    const { targetInfos } = await rpc('Target.getTargets');
    const worker = targetInfos.find(target => target.type === 'service_worker' && target.url.startsWith('chrome-extension://')
      && new URL(target.url).pathname === `/${background.service_worker}`);
    assert.ok(worker, 'expected the loaded extension worker');
    ({ targetId } = await rpc('Target.createTarget', { url: `chrome-extension://${new URL(worker.url).hostname}/sidepanel.html` }));
    ({ sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true }));
    await rpc('Target.activateTarget', { targetId });
    await until(() => ui(`!!document.querySelector('${card} .assistant-workspace')`).catch(() => false), Boolean, 'assistant workspace');
    await setFixture('enable');
    await ui(`document.querySelector('${card} [data-view="mail"]').click()`);
    await waitFor(hasPrimary('Kolla mina mejl'), 'the Mejl start button');
    await press('Kolla mina mejl');
    await waitFor(state => state.sentence === 'Kollar dina mejl…' && hasPrimary('Stoppa')(state), 'running status with Stoppa as the main action');
    const started = await current();
    assert.equal(started.task, 'check-mail');
    assert.equal(started.status, 'running');
    passed('Kolla mina mejl starts a real panel request and changes the inbox action to Stoppa');

    await tabTo('Stoppa');
    await ui('void (window.__mailCheckStop = document.activeElement)');
    const focusStayed = () => ui(`document.activeElement === window.__mailCheckStop && document.activeElement.matches(':focus-visible')`);
    for (const [area, display, threads] of [['inbox', /inkorg/i, '2'], ['sent', /skickat/i, '4']]) {
      await setFixture('progress', { area, threads });
      const state = await waitFor(state => /Testkonto Gmail/.test(state.stage) && display.test(state.stage) && state.count.includes(`${threads} trådar`), `polled ${area} stage and thread count`);
      assert.equal(state.stageLive, 'polite');
      assert.equal(await focusStayed(), true, 'the focused Stoppa survives a stage change');
    }
    await ui(`(() => {
      window.__mailCheckAnnouncements = 0;
      const observer = new MutationObserver(records => window.__mailCheckAnnouncements += records.length);
      for (const selector of ['.assistant-mail-status-sentence', '.assistant-mail-status-stage']) {
        observer.observe(document.querySelector(${JSON.stringify(inbox)}).querySelector(selector), { childList: true, characterData: true, subtree: true });
      }
      window.__mailCheckStatusObserver = observer;
    })()`);
    await setFixture('progress', { area: 'sent', threads: '5' });
    await waitFor(state => state.count?.includes('5 trådar'), 'polled count update with the same stage');
    assert.equal(await ui('window.__mailCheckStatusObserver.disconnect(); window.__mailCheckAnnouncements'), 0, 'a count-only poll does not rewrite either live announcement');
    assert.equal(await focusStayed(), true, 'the focused Stoppa survives a count-only poll');
    passed('polling announces Inkorgen and Skickat with the account, preserves keyboard focus and leaves count-only updates silent');

    await press('Stoppa');
    await waitFor(state => /pausad/i.test(state.sentence) && hasPrimary('Fortsätt')(state), 'paused status with Fortsätt');
    assert.equal((await current()).status, 'paused');
    await press('Fortsätt');
    await waitFor(state => hasPrimary('Stoppa')(state) && state.count.includes('5 trådar'), 'running status with saved progress after Fortsätt');
    assert.equal((await current()).resumedFrom, started.id);
    passed('the keyboard can stop and resume the same mail check');

    await setFixture('finish', { login: 'true' });
    const partial = await waitFor(state => state.sentence === 'Kontrollen är delvis klar.' && hasPrimary('Fortsätt saknade delar')(state), 'partial status with a continuation action');
    assert.match(partial.alerts.find(([id]) => id === accounts[1].id)?.[1] ?? '', /Testkonto Outlook.*logga[s]? in/i);
    assert.match(partial.coverage, /2 mejl.*datum/i);
    await press('Åtgärda');
    const loginAction = await until(async () => JSON.parse((await command('history', { action: 'fixture-state' })).description).opens.at(-1), Boolean, 'the login action reaches Outlook');
    assert.deepEqual(loginAction, { accountId: accounts[1].id });
    const incompleteId = (await current()).id;
    await press('Fortsätt saknade delar');
    await waitFor(state => hasPrimary('Stoppa')(state) && /Testkonto Outlook/.test(state.stage), 'the missing account is being checked');
    assert.equal((await current()).resumedFrom, incompleteId);
    passed('an expired login identifies and opens the affected account, and the partial result can resume');

    await setFixture('finish', { limit: 'true' });
    const capped = await waitFor(hasPrimary('Ny kontroll'), 'new check after 30 reviewed threads');
    assert.equal(capped.actions.includes('Fortsätt saknade delar'), false);
    await press('Ny kontroll');
    await waitFor(state => hasPrimary('Stoppa')(state), 'fresh check');
    assert.equal((await current()).resumedFrom, undefined);
    passed('a check at its per-account limit offers a fresh allowance instead of a stalled continuation');
    await setFixture('finish');
    const limited = await waitFor(state => /kollat med begränsningar/i.test(state.sentence), 'completion with an undated-coverage warning');
    assert.match(limited.coverage, /2 mejl.*datum/i);
    assert.equal(limited.actions.includes('Fortsätt saknade delar'), false);
    assert.equal(limited.alerts.some(([id]) => id === accounts[1].id), false);
    passed('undated mail stays visible as a coverage limitation after the login succeeds');

    const { assistant: seeded } = await setFixture('seed-list');
    assert.equal(seeded.items.length, 10);
    for (const id of Object.values(matches)) {
      assert.equal(seeded.items.some(item => item.id === id), false, 'the matches are outside the first full-item page');
      const row = seeded.mailRows.find(item => item.id === id);
      assert.ok(row);
      assert.equal(Object.hasOwn(row, 'summary'), false, 'the list index carries no item detail');
    }
    const search = `${inbox} input[type="search"]`;
    const filter = `${inbox} select[name="mail-account"]`;
    const rows = () => ui(`(() => {
      const inbox = document.querySelector(${JSON.stringify(inbox)});
      const panel = inbox.querySelector('[data-panel]:not([hidden])');
      if (inbox.hidden || !panel) return null;
      return {
        tab: panel.dataset.panel,
        ids: [...panel.querySelectorAll('[data-item-id]')].map(row => row.dataset.itemId),
        search: inbox.querySelector('input[type="search"]').value,
        account: inbox.querySelector('select[name="mail-account"]').value,
      };
    })()`);
    const expectRows = (tab, account, ids) => until(rows, state => state?.tab === tab && state.account === account &&
      state.search === 'ÅRSRAPPORT' && JSON.stringify(state.ids) === JSON.stringify(ids), `search results on ${tab} for ${account || 'all accounts'}`);
    await until(rows, state => state?.ids.length === 10 && state.ids.every(id => id.startsWith('mail-check-first-')), 'first page of the local list');
    await ui(`document.querySelector(${JSON.stringify(search)}).focus()`);
    await rpc('Input.insertText', { text: 'ÅRSRAPPORT' }, sessionId);
    await expectRows('todo', '', [matches.gmailTodo, matches.outlookTodo]);

    const selectAccount = account => ui(`(() => {
      const filter = document.querySelector(${JSON.stringify(filter)});
      filter.value = ${JSON.stringify(account)};
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await selectAccount(accounts[0].id);
    await expectRows('todo', accounts[0].id, [matches.gmailTodo]);
    await ui(`document.querySelector('${inbox} [data-item-id="${matches.gmailTodo}"] .assistant-mail-row').click()`);
    const detail = `${card} .assistant-mail-detail`;
    await until(() => ui(`(() => {
      const detail = document.querySelector(${JSON.stringify(detail)});
      return !detail.hidden && { id: detail.dataset.itemId, text: detail.textContent };
    })()`), state => state?.id === matches.gmailTodo && state.text.includes(resultDetail), 'detail fetched for a result outside the first page');
    await ui(`document.querySelector('${detail} textarea').focus()`);
    await rpc('Input.insertText', { text: 'Sparad ändring. ' }, sessionId);
    await until(async () => (await command('status', { mailItemId: matches.gmailTodo })).assistantMailItem?.draft,
      draft => draft.includes('Sparad ändring.'), 'edited draft saved for the off-page result');
    await ui(`document.querySelector('${card} .assistant-back').click()`);
    await expectRows('todo', accounts[0].id, [matches.gmailTodo]);
    passed('local search finds subjects and senders beyond the first full-item page and opens the fetched detail');

    await ui(`document.querySelector('${inbox} [data-tab="todo"]').focus()`);
    await keyboard('ArrowRight', 39);
    await expectRows('done', accounts[0].id, [matches.gmailDone]);
    await selectAccount(accounts[1].id);
    await expectRows('done', accounts[1].id, [matches.outlookDone]);
    await ui(`document.querySelector('${inbox} [data-tab="done"]').focus()`);
    await keyboard('ArrowLeft', 37);
    await expectRows('todo', accounts[1].id, [matches.outlookTodo]);
    passed('switching Klart and Att göra keeps the search and applies the selected account');
    await ui(`document.querySelector('${inbox} [data-item-id="${matches.outlookTodo}"] [data-mark-done]').click()`);
    await expectRows('todo', accounts[1].id, []);
    await press('Ångra');
    await expectRows('todo', accounts[1].id, [matches.outlookTodo]);
    passed('dismiss and Undo work on a search result outside the first full-item page');
  } finally {
    stop();
    await cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runMailCheckTest();
