import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createGameServer } from '../server.mjs';

test('creating a room renders the lobby and its settings can be edited', async t => {
  const server = createGameServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const origin = 'http://127.0.0.1:' + server.address().port;
  const source = await fetch(origin + '/app.js').then(response => response.text());
  const listeners = new Map();
  const element = () => ({
    dataset: {},
    classList: { remove() {} },
    addEventListener() {},
    setAttribute() {},
  });
  const sidebar = { ...element(), addEventListener: (type, listener) => listeners.set(type, listener) };
  const nodes = {
    '#table': element(),
    '#sidebar': sidebar,
    '#notice': element(),
    '#room-tag': element(),
    '#rules-button': element(),
    '[data-action="start"]': { disabled: true },
  };
  const values = new Map();
  let currentUrl = new URL(origin);
  const context = {
    URL,
    location: currentUrl,
    history: { replaceState: (_state, _title, url) => { currentUrl = url; } },
    crypto,
    performance,
    AbortSignal,
    fetch: (path, options) => fetch(new URL(path, origin), options),
    setTimeout() {},
    setInterval() {},
    console,
    document: { body: element(), activeElement: element(), querySelector: selector => nodes[selector] ?? null },
    window: {
      localStorage: {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
      },
    },
  };

  await runInNewContext(source + '\nmutate("create");', context);
  assert.match(currentUrl.searchParams.get('room'), /^[\w-]{12}$/);
  assert.match(sidebar.innerHTML, /房间设置/);
  assert.match(sidebar.innerHTML, /name="memorySeconds"/);
  assert.equal(nodes['#notice'].hidden, true);

  const save = { disabled: true };
  listeners.get('input')({
    target: {
      form: {
        id: 'settings',
        elements: {
          memorySeconds: { valueAsNumber: 9 },
          pickSeconds: { valueAsNumber: 180 },
          rounds: { valueAsNumber: 5 },
          jokers: { checked: false },
        },
        querySelector: () => save,
      },
    },
  });
  assert.equal(save.disabled, false);
  await runInNewContext('mutate("settings", settingsDraft);', context);
  assert.match(sidebar.innerHTML, /name="memorySeconds"[^>]*value="9"/);
  assert.equal(nodes['#notice'].hidden, true);
});
