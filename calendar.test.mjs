import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';

const browserPath = process.env.YANDEX_BROWSER_PATH ?? join(process.env.LOCALAPPDATA, 'Yandex', 'YandexBrowser', 'Application', 'browser.exe');
const key = 'driving-practice-planner-v1';

test('Local calendar, form and storage in Yandex Browser', { timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'driving-planner-test-'));
  const profile = join(root, 'profile');
  const browser = spawn(browserPath, [
    '--headless', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let socket;
  try {
    const files = ['index.html', 'style.css', 'script.js'];
    await Promise.all(files.map((file) => copyFile(new URL(file, import.meta.url), join(root, file))));
    const portFile = join(profile, 'DevToolsActivePort');
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      port = (await readFile(portFile, 'utf8').catch(() => '')).split('\n')[0];
      if (!port) await setTimeout(100);
    }
    assert.ok(port, 'Yandex Browser DevTools did not start (set YANDEX_BROWSER_PATH if installed elsewhere)');
    const tabs = await fetch('http://127.0.0.1:' + port + '/json/list').then((result) => result.json());
    const page = tabs.find((tab) => tab.type === 'page');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const pending = new Map();
    let requestId = 0;
    socket.addEventListener('message', ({ data }) => {
      const { id, error, result } = JSON.parse(data);
      if (!pending.has(id)) return;
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++requestId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const run = async (statement) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: statement, returnByValue: true
      });
      assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
      return result.value;
    };
    const check = async (statement, expected) => assert.deepEqual(await run(statement), expected, statement);
    const navigate = async (address = pathToFileURL(join(root, 'index.html')).href) => {
      const loaded = new Promise((resolve) => {
        function onEvent({ data }) {
          if (JSON.parse(data).method !== 'Page.loadEventFired') return;
          socket.removeEventListener('message', onEvent);
          resolve();
        }
        socket.addEventListener('message', onEvent);
      });
      const result = await send('Page.navigate', { url: address });
      assert.ok(!result.errorText, result.errorText);
      await loaded;
    };
    const records = () => run('JSON.parse(localStorage.getItem(' + JSON.stringify(key) + '))');
    const selected = () => run('document.querySelector("#calendar [aria-pressed=true]").dataset.date');
    const fill = (time, duration) => run('document.querySelector("#time").value = ' + JSON.stringify(time)
      + '; document.querySelector("#duration").value = ' + JSON.stringify(String(duration)));
    const submit = () => run('document.querySelector("#save").click()');
    const openSingle = () => run(`(() => {
      document.querySelector('#add').click();
      const frequency = document.querySelector('#frequency');
      frequency.value = 'once';
      frequency.dispatchEvent(new Event('change'));
    })()`);

    const { product } = await send('Browser.getVersion');
    console.log('Browser:', product);
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0
    });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'Date.now = () => Date.parse("2030-12-31T21:05:00Z")'
    });

    await navigate(new URL('index.html', import.meta.url).href);
    assert.equal(await selected(), '2031-01-01');
    await navigate();
    await check('new Date(Date.now()).getDate()', 31);
    assert.equal(await selected(), '2031-01-01');
    await run('document.querySelector("#previous-month").click()');
    assert.equal(await selected(), '2030-12-01');
    await run('document.querySelector("#next-month").click()');
    assert.equal(await selected(), '2031-01-01');
    await run('document.querySelector("[data-date=\'2031-01-02\']").click()');
    assert.equal(await selected(), '2031-01-02');
    await run('document.querySelector("#today").click()');
    assert.equal(await selected(), '2031-01-01');

    await openSingle();
    await check('document.querySelector("#date").value', '2031-01-01');
    await fill('00:04', 60);
    await submit();
    assert.equal(await records(), null);
    await check('document.querySelector("#time").value', '00:04');
    for (const invalid of [0, 1441, 1.5]) {
      await fill('14:00', invalid);
      await submit();
      assert.equal(await records(), null);
      await check('document.querySelector("#duration").valueAsNumber', invalid);
    }
    await fill('14:00', 1);
    await submit();
    await check('document.querySelectorAll("#reminder-list article").length', 1);
    await openSingle();
    await fill('12:00', 1440);
    await submit();
    await openSingle();
    await fill('13:00', 60);
    await submit();
    const saved = await records();
    assert.deepEqual(saved.map(({ duration }) => duration), [1, 1440, 60]);
    assert.equal(new Set(saved.map(({ id }) => id)).size, 3);
    await openSingle();
    await fill('12:00', 60);
    await submit();
    assert.deepEqual(await records(), saved);
    await check('document.querySelector("#lesson-form").hidden', false);
    const withDuplicate = [...saved, { ...saved[1], id: 'previous-duplicate', duration: 90 }];
    await run('localStorage.setItem(' + JSON.stringify(key) + ', ' + JSON.stringify(JSON.stringify(withDuplicate)) + ')');
    await navigate();
    await check('Array.from(document.querySelectorAll("#schedule time"), (item) => item.dateTime.slice(11, 16))',
      ['12:00', '13:00', '14:00']);
    await check('Number(document.querySelector("[data-date=\'2031-01-01\'] .day-count").textContent)', 3);
    assert.deepEqual(await records(), withDuplicate);
    await run('document.querySelector("[data-date=\'2031-01-02\']").click()');
    await check('document.querySelectorAll("#schedule article").length', 0);

    await run(`document.querySelector('#add').click();
      document.querySelector('#date').value = '2031-01-25';
      document.querySelector('#repeat-count').value = '3';`);
    await check('document.querySelector("#frequency").value', 'weekly');
    await fill('10:15', 90);
    await submit();
    await navigate();
    const series = (await records()).slice(withDuplicate.length);
    assert.deepEqual(series.map(({ start, duration }) => [start, duration]), [
      ['2031-01-25T10:15', 90], ['2031-02-01T10:15', 90], ['2031-02-08T10:15', 90]
    ]);
    assert.equal(new Set(series.map(({ id }) => id)).size, 3);
    await run(`document.querySelector('#add').click();
      document.querySelector('#date').value = '2031-01-18';
      document.querySelector('#repeat-count').value = '2';`);
    await fill('10:15', 60);
    await submit();
    assert.deepEqual(await records(), [...withDuplicate, ...series]);
    await check('document.querySelector("#lesson-form").hidden', false);
    await run('document.querySelector("#close-form").click()');

    const awaiting = ['2031-01-02T00:06', '2031-01-01T23:00', '2031-01-01T23:30'].map((start, i) => ({
      id: 'reminder-' + i, start, duration: 60, status: 'pending', history: []
    }));
    await run('localStorage.setItem(' + JSON.stringify(key) + ', ' + JSON.stringify(JSON.stringify(awaiting)) + ')');
    await navigate();
    const remindersCount = 'document.querySelectorAll("#reminder-list article").length';
    await check(remindersCount, 2);
    await run(`Date.now = () => Date.parse('2030-12-31T21:06:00Z');
      document.dispatchEvent(new Event('visibilitychange'));`);
    await check(remindersCount, 3);
    const reminderAction = (card, action) => run(`document.querySelectorAll('#reminder-list article')[${card}]
      .querySelectorAll('button')[${action}].click()`);
    await reminderAction(0, 0);
    assert.equal((await records())[1].status, 'confirmed');
    await check(remindersCount, 2);
    await reminderAction(0, 1);
    await check('document.querySelector("#lesson-form").hidden', false);
    await run('document.querySelector("#date").value = "2031-01-03"');
    await submit();
    assert.equal((await records())[2].start, '2031-01-03T23:30');
    await check(remindersCount, 1);
    await run('window.confirm = () => true');
    await reminderAction(0, 2);
    assert.equal((await records())[0].status, 'cancelled');
    await check('document.querySelector("#reminders").hidden', true);
    await navigate();
    await check('document.querySelector("#reminders").hidden', true);
    await run(`Date.now = () => Date.parse('2031-01-03T20:29:00Z');
      document.dispatchEvent(new Event('visibilitychange'));`);
    await check(remindersCount, 1);
    await run(`Date.now = () => Date.parse('2031-01-03T20:30:00Z');
      document.dispatchEvent(new Event('visibilitychange'));`);
    await check('document.querySelector("#reminders").hidden', true);

    const moving = { id: 'moving', start: '2031-01-20T12:00', status: 'pending', duration: 60, history: [] };
    await run('localStorage.setItem(' + JSON.stringify(key) + ', ' + JSON.stringify(JSON.stringify([moving])) + ')');
    await navigate();
    await run('document.querySelector("[data-date=\'2031-01-20\']").click(); document.querySelector("#schedule .actions button").click()');
    assert.equal((await records())[0].status, 'confirmed');
    for (const [index, destination] of [[0, '2031-01-25'], [1, '2031-01-15']]) {
      await run('document.querySelectorAll("#schedule .actions button")[' + index + '].click()');
      await run('document.querySelector("#date").value = ' + JSON.stringify(destination));
      await submit();
    }
    assert.equal((await records())[0].status, 'pending');
    await check('Array.from(document.querySelectorAll("#schedule li"), (item) => item.textContent.match(/25|20/)[0])',
      ['25', '20']);
    await run('window.confirm = () => true; document.querySelectorAll("#schedule .actions button")[2].click()');
    assert.equal((await records())[0].status, 'cancelled');

    const overnight = { id: 'overnight', start: '2031-01-01T23:30', status: 'confirmed', duration: 60, history: [] };
    await run('localStorage.setItem(' + JSON.stringify(key) + ', ' + JSON.stringify(JSON.stringify([overnight])) + ')');
    await navigate();
    await run('document.querySelectorAll("#schedule .actions button")[2].click()');
    await check('document.querySelector("#time").disabled', true);
    await run('document.querySelector("#duration").value = "90"');
    await submit();
    const longer = { ...overnight, duration: 90 };
    assert.deepEqual(await records(), [longer]);

    await run(`document.querySelector('#schedule .actions button').click();
      document.querySelector('#date').value = '2031-01-03';
      Date.now = () => Date.parse('2031-01-01T20:30:00Z');`);
    await submit();
    await check('document.querySelector("#lesson-form").hidden', false);
    await check('document.querySelector("#date").value', '2031-01-03');
    assert.deepEqual(await records(), [longer]);
    await run(`document.querySelector('#close-form').click();
      document.dispatchEvent(new Event('visibilitychange'));`);
    await check('document.querySelectorAll("#completed-lessons article").length', 0);
    await run(`Date.now = () => Date.parse('2031-01-01T22:00:00Z');
      document.dispatchEvent(new Event('visibilitychange'));
      document.querySelector('#completed-lessons').closest('details').open = true;`);
    await check('document.querySelectorAll("#completed-lessons article").length', 1);
    await run('document.querySelector("#completed-lessons article summary").click()');
    await run('document.querySelector("#completed-lessons article button").click()');
    assert.equal((await records())[0].attendance, 'attended');
    await run('document.querySelector("#completed-lessons article summary").click()');
    await run('document.querySelectorAll("#completed-lessons article button")[1].click()');
    assert.equal((await records())[0].attendance, 'missed');
    await run('document.querySelector("#completed-lessons article summary").click()');
    await run('document.querySelectorAll("#completed-lessons article button")[2].click()');
    assert.equal((await records())[0].attendance, null);

    const legacy = [{ id: 'old', start: '2031-01-01T15:00', status: 'confirmed',
      history: ['2031-01-20T15:00', '2031-01-25T15:00'] }];
    await run('localStorage.setItem(' + JSON.stringify(key) + ', ' + JSON.stringify(JSON.stringify(legacy)) + ')');
    await navigate();
    await check('document.querySelector("#schedule article").classList.contains("confirmed")', true);
    await check('document.querySelectorAll("#schedule li").length', 2);
    assert.deepEqual(await records(), legacy);

    await run('Storage.prototype.setItem = () => { throw new Error("write unavailable"); }');
    await openSingle();
    await fill('16:00', 60);
    await submit();
    assert.deepEqual(await records(), legacy);
    await check('document.querySelectorAll("#schedule article").length', 1);
    await check('document.querySelector("#lesson-form").hidden', false);
    await navigate();

    await run('localStorage.setItem(' + JSON.stringify(key) + ', "[{}]")');
    await navigate();
    await check('document.querySelector("#add").disabled', true);
    await check('localStorage.getItem(' + JSON.stringify(key) + ')', '[{}]');
    const denied = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'Storage.prototype.getItem = () => { throw new Error("read unavailable"); }'
    });
    await navigate();
    await check('document.querySelector("#add").disabled', true);
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: denied.identifier });
  } finally {
    if (socket) socket.close();
    if (browser.pid && browser.exitCode === null) {
      const ended = new Promise((resolve) => browser.once('exit', resolve));
      browser.kill();
      await ended;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
