import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { allowedDeclarations, bestHand, compareHands, DECK, deal, rankHand, scoreRound } from '../src/poker.mjs';
import { createRooms } from '../src/rooms.mjs';
import { createGameServer } from '../server.mjs';

const strong = rankHand(['AH', 'KH', 'QH', 'JH', 'TH']);
const pairKings = rankHand(['KH', 'KS', 'QH', 'JD', 'TC']);
const pairQueens = rankHand(['QH', 'QS', 'KH', 'JD', 'TC']);

test('five-card ranks handle the wheel, full house, suit ties and all kickers', () => {
  assert.deepEqual(rankHand(['AS', '2D', '3H', '4S', '5C']), [4, 5]);
  assert.deepEqual(rankHand(['TS', 'TD', 'TH', '4S', '4C']), [6, 10, 4]);
  assert.deepEqual(strong, [9]);
  assert.equal(compareHands(pairKings, pairQueens), 1);
  assert.equal(compareHands(pairKings, rankHand(['KD', 'KC', 'QC', 'JS', 'TD'])), 0);
  assert.equal(compareHands(pairKings, rankHand(['KH', 'KS', 'QH', 'JD', '9C'])), 1);
});

test('deal has no duplicates, at most one Joker, and implements the equal-marginal branches', () => {
  const ordinary = deal(false, () => 0);
  assert.equal(new Set([...ordinary.memory, ...ordinary.community]).size, 12);
  const branches = [];
  for (let gate = 0; gate < 9; gate++) {
    for (let position = 0; position < 12; position++) {
      for (let joker = 0; joker < 2; joker++) {
        const branchesAfterShuffle = [gate, position, joker];
        let calls = 0;
        const { memory, community } = deal(true, () => calls++ < 51 ? 0 : branchesAfterShuffle.shift());
        const cards = [...memory, ...community];
        assert.equal(new Set(cards).size, 12);
        assert.equal(cards.includes('X1') || cards.includes('X2'), gate < 4);
        branches.push(cards);
      }
    }
  }
  for (const joker of ['X1', 'X2']) {
    assert.equal(branches.filter(cards => cards.includes(joker)).length / branches.length, 12 / 54);
    for (let position = 0; position < 12; position++) {
      assert.equal(branches.filter(cards => cards[position] === joker).length / branches.length, 1 / 54);
    }
  }
  const ordinaryOccurrences = branches.flat().filter(card => DECK.includes(card)).length;
  assert.equal(ordinaryOccurrences / (branches.length * DECK.length), 12 / 54);
});

test('scores cover wins, timing, both kinds of ties, and single or double forfeits', () => {
  const entry = (rank, order) => ({ rank, order });
  const cases = [
    [entry(strong, 1), entry(pairKings, 2), [4, 0]],
    [entry(strong, 2), entry(pairKings, 1), [3, 0]],
    [entry(pairQueens, 1), entry(pairKings, 2), [1, 2]],
    [entry(pairKings, 1), entry(pairQueens, 2), [3, 0]],
    [entry(pairKings, 1), entry(pairKings, 2), [1, 0]],
    [entry(strong, 2), entry(strong, 1), [0, 1]],
    [entry(strong, 1), null, [4, 0]],
    [null, entry(pairKings, 1), [0, 3]],
    [null, null, [0, 0]],
  ];
  for (const [a, b, expected] of cases) {
    const { points, speed } = scoreRound([a, b], strong);
    assert.deepEqual(points.map((value, index) => value + speed[index]), expected);
  }
});

const memory = ['X1', 'TH', 'AD', 'AC', 'KS', '2D', '3C', '4C', '5S'];
const community = ['AH', 'KH', 'QH'];
const board = { memory, community };

test('best search considers Joker assignments and excludes every standard card on the table', () => {
  assert.equal(allowedDeclarations(board).includes('AD'), false);
  assert.equal(allowedDeclarations(board).includes('AH'), false);
  assert.deepEqual(bestHand(board), { rank: [9], picks: [0, 1], declaration: 'JH', hand: ['JH', 'TH', ...community] });
});

function setup() {
  let time = 1000;
  const rooms = createRooms({ clock: () => time, boardFactory: () => board });
  const id = rooms.create('A').id;
  const a = (action, data) => rooms.request(id, 'A', action, data);
  const b = (action, data) => rooms.request(id, 'B', action, data);
  return { rooms, id, a, b, jump: seconds => { time += seconds * 1000; } };
}

test('two seats, settings ownership, consent reset, hidden board and submissions, Joker retry, and rematch', () => {
  const { rooms, id, a, b, jump } = setup();
  assert.equal(rooms.create('A').id, id);
  assert.throws(() => a('start'), { code: 'NOT_READY' });
  b('join');
  assert.throws(() => rooms.request(id, 'C', 'join'), { code: 'ROOM_FULL' });
  assert.throws(() => b('settings'), { code: 'HOST_ONLY' });
  a('ready', { ready: true });
  b('ready', { ready: true });
  const options = { memorySeconds: 1, pickSeconds: 3, rounds: 1, jokers: true };
  assert.deepEqual(a('settings', options).players.map(player => player.ready), [false, false]);
  a('ready', { ready: true });
  b('ready', { ready: true });
  const started = a('start');
  assert.deepEqual(started.memory, memory);
  assert.equal(b('state').community, null);
  jump(1);
  const active = b('state');
  assert.equal(active.memory, null);
  assert.deepEqual(active.community, community);
  const roundKey = active.roundKey;
  assert.throws(() => a('confirm', { roundKey, picks: [0, 1] }), { code: 'JOKER_REQUIRED' });
  assert.throws(() => a('confirm', { roundKey, picks: [0, 1], declaration: '2D' }), { code: 'JOKER_INVALID' });
  const weak = b('confirm', { roundKey, picks: [2, 4] });
  assert.deepEqual(weak.ownSubmission, { picks: [2, 4] });
  const waiting = a('state');
  assert.deepEqual(waiting.players.map(person => person.confirmed), [false, true]);
  assert.equal(waiting.deadline, active.deadline);
  assert.equal(waiting.ownSubmission, null);
  assert.equal(waiting.result, null);
  assert.deepEqual(Object.keys(waiting.players[1]).sort(), ['confirmed', 'name', 'ready', 'score']);
  const result = a('confirm', { roundKey, picks: [0, 1], declaration: 'JH' });
  assert.equal(result.phase, 'finished');
  assert.deepEqual(result.players.map(player => player.score), [3, 0]);
  assert.deepEqual(result.result.players.map(player => player.submission.order), [2, 1]);
  assert.equal(b('confirm', { roundKey, picks: [0, 1] }).players[0].score, 3);
  assert.deepEqual(a('rematch', { roundKey }).players.map(player => [player.ready, player.score]), [[false, 0], [false, 0]]);
  a('ready', { ready: true });
  b('ready', { ready: true });
  a('start');
  jump(1);
  assert.throws(() => a('confirm', { roundKey, picks: [1, 2] }), { code: 'ROUND' });
});

test('deadline derives from prior phase even if both clients disconnect, and late submissions cannot score', () => {
  const { a, b, jump } = setup();
  b('join');
  a('settings', { memorySeconds: 1, pickSeconds: 1, rounds: 2, jokers: true });
  a('ready', { ready: true });
  b('ready', { ready: true });
  const { roundKey } = a('start');
  jump(2);
  assert.throws(() => a('confirm', { roundKey, picks: [0, 1], declaration: 'JH' }), { code: 'PHASE' });
  assert.deepEqual(a('state').players.map(player => player.score), [0, 0]);
  const next = a('next', { roundKey });
  assert.equal(next.round, 2);
  jump(1);
  a('confirm', { roundKey: next.roundKey, picks: [0, 1], declaration: 'JH' });
  jump(1);
  assert.deepEqual(b('state').players.map(player => player.score), [4, 0]);
  assert.equal(a('state').phase, 'finished');
});

test('host can start a fresh game after an intermediate result with the same seats', () => {
  const { id, a, b, jump } = setup();
  b('join');
  b('name', { name: '  小林  ' });
  assert.equal(a('state').players[1].name, '小林');
  assert.throws(() => a('name', { name: 'a'.repeat(25) }), { code: 'NAME' });
  const previous = { memorySeconds: 1, pickSeconds: 3, rounds: 5, jokers: true };
  a('settings', previous);
  a('ready', { ready: true });
  b('ready', { ready: true });
  const { roundKey } = a('start');
  assert.throws(() => a('rematch', { roundKey }), { code: 'PHASE' });
  jump(1);
  a('confirm', { roundKey, picks: [0, 1], declaration: 'JH' });
  const result = b('confirm', { roundKey, picks: [2, 4] });
  assert.equal(result.phase, 'reveal');
  assert.equal(result.players[0].score, 4);
  assert.throws(() => b('rematch', { roundKey }), { code: 'HOST_ONLY' });
  assert.throws(() => a('rematch', { roundKey: 'old-round' }), { code: 'ROUND' });

  const reset = a('rematch', { roundKey });
  assert.equal(reset.id, id);
  assert.equal(reset.phase, 'lobby');
  assert.equal(reset.round, 0);
  assert.equal(reset.result, null);
  assert.deepEqual(reset.settings, previous);
  assert.deepEqual(b('state').players.map(player => [player.ready, player.score]), [[false, 0], [false, 0]]);
  assert.equal(b('state').you, 1);
  assert.equal(reset.players[1].name, '小林');
  b('name', { name: '' });
  assert.equal(a('state').players[1].name, '');
  assert.throws(() => a('start'), { code: 'NOT_READY' });
  const customized = { memorySeconds: 12, pickSeconds: 90, rounds: 3, jokers: false };
  a('settings', customized);
  a('ready', { ready: true });
  b('ready', { ready: true });
  const next = a('start');
  assert.equal(next.round, 1);
  assert.notEqual(next.roundKey, roundKey);
  assert.deepEqual(next.settings, customized);
});

test('match report separates first confirmations from speed points and excludes timeouts from durations', () => {
  const { a, b, jump } = setup();
  b('join');
  a('settings', { memorySeconds: 1, pickSeconds: 2, rounds: 3, jokers: true });
  a('ready', { ready: true });
  b('ready', { ready: true });
  const first = a('start');
  jump(1.2);
  b('confirm', { roundKey: first.roundKey, picks: [2, 4] });
  jump(0.65);
  const firstResult = a('confirm', { roundKey: first.roundKey, picks: [0, 1], declaration: 'JH' });
  assert.equal(firstResult.matchStats, null);

  const second = a('next', { roundKey: first.roundKey });
  jump(1.35);
  b('confirm', { roundKey: second.roundKey, picks: [2, 4] });
  jump(1.65);
  a('next', { roundKey: second.roundKey });
  jump(3);
  const finished = a('state');
  assert.equal(finished.phase, 'finished');
  assert.deepEqual(finished.players.map(player => player.score), [3, 3]);
  assert.deepEqual(finished.matchStats, [
    { firstCount: 0, bestTimeMs: 850, averageTimeMs: 850, bestHandCount: 1, speedPoints: 0, timeouts: 2 },
    { firstCount: 2, bestTimeMs: 200, averageTimeMs: 275, bestHandCount: 0, speedPoints: 1, timeouts: 1 },
  ]);
  assert.deepEqual(b('state').matchStats, finished.matchStats);
  assert.equal(a('rematch', { roundKey: finished.roundKey }).matchStats, null);
  a('settings', { memorySeconds: 1, pickSeconds: 2, rounds: 1, jokers: true });
  a('ready', { ready: true });
  b('ready', { ready: true });
  a('start');
  jump(3);
  assert.deepEqual(a('state').matchStats, Array(2).fill(
    { firstCount: 0, bestTimeMs: null, averageTimeMs: null, bestHandCount: 0, speedPoints: 0, timeouts: 1 }
  ));
});

test('a public Joker can be declared differently by each player', () => {
  let now = 0;
  const rooms = createRooms({
    clock: () => now,
    boardFactory: () => ({ memory: ['AH', 'TH', 'AD', 'AC', 'KS', '2D', '3C', '4C', '5S'], community: ['X1', 'KH', 'QH'] }),
  });
  const { id } = rooms.create('a');
  const request = (seat, action, payload) => rooms.request(id, seat, action, payload);
  request('b', 'join');
  request('a', 'ready', { ready: true });
  request('b', 'ready', { ready: true });
  const { roundKey } = request('a', 'start');
  now = 15000;
  request('b', 'confirm', { roundKey, picks: [0, 1], declaration: 'AS' });
  const final = request('a', 'confirm', { roundKey, picks: [0, 1], declaration: 'JH' });
  assert.deepEqual(final.result.players.map(player => player.submission.declaration), ['JH', 'AS']);
  assert.deepEqual(final.players.map(player => player.score), [3, 0]);
});

test('HTTP serves the client and independent seats can share a room using only its invite ID', async t => {
  let time = 0;
  const server = createGameServer({ rooms: createRooms({ clock: () => time, boardFactory: () => board }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method, token, body) => fetch(origin + path, {
    method,
    headers: { authorization: 'Bearer ' + token.repeat(64) },
    body: body && JSON.stringify(body),
  });
  const created = await request('/api/rooms', 'POST', 'a');
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const room = '/api/rooms/' + id;
  const page = await fetch(origin + '/?room=' + id);
  assert.match(await page.text(), /双人记忆德扑/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  for (const [asset, type] of [['/app.js', 'text/javascript'], ['/styles.css', 'text/css'], ['/favicon.svg', 'image/svg+xml']]) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(type));
    await response.arrayBuffer();
  }
  assert.equal((await request(room, 'GET', 'b')).status, 401);
  const guest = await request(room + '/join', 'POST', 'b');
  assert.equal((await guest.json()).you, 1);
  const settings = await request(room + '/settings', 'POST', 'a',
    { memorySeconds: 15, pickSeconds: 180, rounds: 1, jokers: true });
  assert.equal(settings.status, 200);
  await Promise.all([request(room + '/ready', 'POST', 'a', { ready: true }),
    request(room + '/ready', 'POST', 'b', { ready: true })]);
  const started = await request(room + '/start', 'POST', 'a');
  const startState = await started.json();
  assert.equal(startState.memory.length, 9);
  assert.equal((await request(room, 'GET', 'b').then(response => response.json())).phase, 'memory');
  time = 15000;
  const first = await request(room + '/confirm', 'POST', 'a', { roundKey: startState.roundKey, picks: [0, 1], declaration: 'JH' });
  assert.deepEqual((await first.json()).ownSubmission, { picks: [0, 1] });
  const second = await request(room + '/confirm', 'POST', 'b', { roundKey: startState.roundKey, picks: [0, 1], declaration: 'JH' });
  assert.equal(second.status, 200);
  const final = await second.json();
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.players.map(seat => seat.score), [1, 0]);
});
