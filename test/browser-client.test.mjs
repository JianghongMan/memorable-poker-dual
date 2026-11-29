import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createGameServer } from '../server.mjs';
import { createRooms } from '../src/rooms.mjs';

test('client renders lobby settings and updates the opponent’s confirmation without replacing selection controls', async t => {
  let time = 0;
  const rooms = createRooms({ clock: () => time });
  const server = createGameServer({ rooms });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const origin = 'http://127.0.0.1:' + server.address().port;
  const source = await fetch(origin + '/app.js').then(response => response.text());
  const page = await fetch(origin).then(response => response.text());
  assert.match(page, /id="rules-button"[^>]*>规则/);
  assert.match(page, /即使你没选那张记忆牌，王也不能作红桃 A/);
  const listeners = new Map();
  const element = () => ({
    dataset: {},
    classList: { remove() {}, toggle() {} },
    addEventListener() {},
    setAttribute() {},
  });
  const sidebar = { ...element(), addEventListener: (type, listener) => listeners.set(type, listener) };
  const nodes = {
    '#table': element(),
    '#sidebar': sidebar,
    '#notice': element(),
    '#match-summary': element(),
    '#room-tag': element(),
    '#rules-button': element(),
    '[data-action="start"]': { disabled: true },
    '#start-hint': element(),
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
  assert.match(sidebar.innerHTML, /id="nickname"/);
  await runInNewContext('mutate("name", { name: "小林<牌>" });', context);
  assert.match(sidebar.innerHTML, /小林&lt;牌&gt;（A）/);
  assert.doesNotMatch(sidebar.innerHTML, /小林<牌>/);
  assert.equal(nodes['#notice'].hidden, true);

  const save = { disabled: true };
  const editMemoryTime = seconds => listeners.get('input')({
    target: {
      form: {
        id: 'settings',
        elements: {
          memorySeconds: { valueAsNumber: seconds },
          pickSeconds: { valueAsNumber: 180 },
          rounds: { valueAsNumber: 5 },
          jokers: { checked: false },
        },
        querySelector: () => save,
      },
    },
  });
  editMemoryTime(9);
  assert.equal(save.disabled, false);
  await runInNewContext('mutate("settings", settingsDraft);', context);
  assert.match(sidebar.innerHTML, /name="memorySeconds"[^>]*value="9"/);
  assert.equal(nodes['#notice'].hidden, true);

  const roomId = currentUrl.searchParams.get('room');
  const host = values.get('memory-holdem:room:' + roomId);
  const guest = 'b'.repeat(64);
  rooms.request(roomId, guest, 'join');
  rooms.request(roomId, guest, 'name', { name: '阿杰' });
  rooms.request(roomId, host, 'ready', { ready: true });
  rooms.request(roomId, guest, 'ready', { ready: true });
  await runInNewContext('poll();', context);
  assert.doesNotMatch(sidebar.innerHTML, /data-action="start"[^>]*disabled/);
  editMemoryTime(10);
  assert.equal(nodes['[data-action="start"]'].disabled, true);
  assert.match(nodes['#start-hint'].textContent, /请先保存修改/);
  editMemoryTime(9);
  assert.equal(save.disabled, true);
  assert.equal(nodes['[data-action="start"]'].disabled, false);
  assert.equal(nodes['#start-hint'].hidden, true);
  assert.equal(rooms.request(roomId, host, 'state').players.every(player => player.ready), true);
  const { roundKey } = rooms.request(roomId, host, 'start');
  time = 9000;
  const status = nodes['#opponent-status'] = element();
  await runInNewContext('poll();', context);
  assert.match(sidebar.innerHTML, /id="opponent-status"[^>]*role="status"/);
  assert.equal(status.textContent, '对方正在选牌');

  rooms.request(roomId, guest, 'confirm', { roundKey, picks: [0, 1] });
  // A full rerender would replace the control tree and interrupt an open selector.
  Object.defineProperty(sidebar, 'innerHTML', { writable: false });
  await runInNewContext('poll();', context);
  assert.equal(status.textContent, '对方已确认手牌');
  assert.equal(nodes['#notice'].hidden, true);

  Object.defineProperty(sidebar, 'innerHTML', { writable: true });
  rooms.request(roomId, host, 'confirm', { roundKey, picks: [0, 1] });
  delete nodes['#opponent-status'];
  await runInNewContext('poll();', context);
  assert.match(sidebar.innerHTML, /data-action="next">开始下一轮<\/button>.*data-action="rematch">新游戏/);
  context.window.confirm = () => false;
  listeners.get('click')({ target: { closest: () => ({ dataset: { action: 'rematch' } }) } });
  assert.equal(rooms.request(roomId, host, 'state').phase, 'reveal');

  const summary = nodes['#match-summary'];
  assert.equal(summary.hidden, true);
  let currentRoundKey = roundKey;
  for (let round = 2; round <= 5; round++) {
    currentRoundKey = rooms.request(roomId, host, 'next', { roundKey: currentRoundKey }).roundKey;
    time += 189000;
  }
  await runInNewContext('poll();', context);
  assert.equal(summary.hidden, false);
  assert.match(summary.innerHTML, /id="match-winner">阿杰（B）赢了！/);
  assert.match(summary.innerHTML, /<caption>整局统计<\/caption>/);
  assert.match(summary.innerHTML, /全场最快<\/strong> 小林&lt;牌&gt;（A）、阿杰（B） · 0.00 秒/);
});
