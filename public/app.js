const $ = selector => document.querySelector(selector);
const table = $('#table');
const sidebar = $('#sidebar');
const notice = $('#notice');
const matchSummary = $('#match-summary');
const ranks = { '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9', T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };
const suits = { S: ['♠', '黑桃'], H: ['♥', '红桃'], D: ['♦', '方块'], C: ['♣', '梅花'] };
const hands = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺', '皇家同花顺'];
const settingRows = [
  ['memorySeconds', '记忆时间', '秒', 1, 300],
  ['pickSeconds', '选牌时间', '秒', 1, 900],
  ['rounds', '回合数量', '轮', 1, 50],
];
const locationUrl = new URL(location.href);
const roomParam = locationUrl.searchParams.get('room');
let roomId = /^[\w-]{12}$/.test(roomParam ?? '') ? roomParam : null;
const homeTokenKey = 'memory-holdem:create';
let state = null;
let screenSignature = '';
let phaseKey = '';
let roomError = '';
let issue = '';
let issueKind = '';
let busy = false;
let pollEpoch = 0;
let deadline = null;
let picks = [];
let rank = '';
let suit = '';
let settingsDraft = null;
let nameDraft = null;
let storage;

try {
  storage = window.localStorage;
  storage.setItem('memory-holdem:available', '1');
  storage.removeItem('memory-holdem:available');
} catch {
  const values = new Map();
  storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

function seatKey() {
  return 'memory-holdem:room:' + roomId;
}

function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function api(action, token, body) {
  const path = '/api/rooms' + (action === 'create' ? '' : '/' + roomId + (action === 'state' ? '' : '/' + action));
  const requestStarted = performance.now();
  const response = await fetch(path, {
    method: action === 'state' ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(7000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { code: data.code });
  return { data, latency: (performance.now() - requestStarted) / 2 };
}

function showIssue(message = '', kind = 'error') {
  issue = message;
  issueKind = kind;
  renderNotice();
}

function renderNotice() {
  const inline = $('#confirm-error');
  const useInline = issueKind === 'confirm' && inline;
  notice.textContent = useInline ? '' : issue;
  notice.hidden = !issue || Boolean(useInline);
  notice.dataset.kind = issueKind;
  if (inline) {
    inline.textContent = useInline ? issue : '';
    inline.hidden = !useInline || !issue;
  }
}

function accept({ data, latency }) {
  const key = data.roundKey ?? data.phase;
  if (key !== phaseKey) {
    phaseKey = key;
    picks = [];
    rank = '';
    suit = '';
    settingsDraft = null;
    nameDraft = null;
  }
  // Confirmation updates only the live status, keeping the other player's controls in place.
  const nextSignature = JSON.stringify({
    ...data,
    serverTime: undefined,
    players: data.players.map(player => player && { name: player.name, ready: player.ready, score: player.score }),
  });
  deadline = data.deadline === null ? null : performance.now() + data.deadline - data.serverTime - latency;
  if (state?.phase === 'pick' && data.phase !== 'pick' && issueKind === 'confirm') showIssue();
  state = data;
  if (nextSignature !== screenSignature) {
    render();
    screenSignature = nextSignature;
  }
  updateOpponentStatus();
  updateTimer();
}

function updateTimer() {
  const output = $('#timer');
  if (!output || deadline === null) return;
  const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  const text = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  if (output.textContent !== text) output.textContent = text;
  output.classList.toggle('urgent', seconds <= 5);
  table.classList.toggle('expired', state?.phase === 'memory' && seconds === 0);
}

function labelCard(code) {
  return code[0] === 'X' ? (code === 'X1' ? '小王' : '大王') : suits[code[1]][1] + ranks[code[0]];
}

function face(code) {
  if (code[0] === 'X') {
    return '<span class="card face joker" role="img" aria-label="' + labelCard(code) + '"><span class="corner">★</span><span class="pip">✦</span><span class="joker-name">' + labelCard(code) + '</span></span>';
  }
  const [symbol] = suits[code[1]];
  const value = ranks[code[0]];
  const red = code[1] === 'H' || code[1] === 'D' ? ' red' : '';
  return '<span class="card face' + red + '" role="img" aria-label="' + labelCard(code) + '"><span class="corner">' + value + '<small>' + symbol + '</small></span><span class="pip">' + symbol + '</span><span class="corner bottom" aria-hidden="true">' + value + '<small>' + symbol + '</small></span></span>';
}

function back(index) {
  return '<span class="card back" aria-hidden="true"><span class="back-medallion">✧</span><span class="position">' + (index + 1) + '</span></span>';
}

function allCards(round, interactive) {
  return Array.from({ length: 9 }, (_, index) => {
    if (round?.memory) return face(round.memory[index]);
    if (!interactive) return back(index);
    return '<button type="button" class="pick-card" data-pick="' + index + '" aria-label="位置 ' + (index + 1) +
      '" aria-pressed="' + picks.includes(index) + '">' + back(index) + '</button>';
  }).join('');
}

function renderTable() {
  const phase = state?.phase ?? 'lobby';
  table.classList.remove('expired');
  const timed = phase === 'memory' || phase === 'pick';
  const picking = phase === 'pick' && !state.ownSubmission;
  const playing = phase !== 'lobby';
  const headings = { lobby: '记忆牌', memory: '记住九张牌', pick: picking ? '选两张记忆牌' : '手牌已确认', reveal: '本轮揭晓', finished: '最终回合揭晓' };
  const notes = { lobby: '开局后，九张牌将在这里翻开。', memory: '记住每张牌的位置，倒计时结束后翻开公共牌。', pick: picking ? '任选两个位置，组成你的五张牌。' : '等待对方确认或选牌时间结束。', reveal: '两位玩家的手牌和得分已公开。', finished: '全部回合已结束。' };
  const previousPick = document.activeElement?.dataset.pick;
  table.innerHTML = '<div class="table-top"><span>记忆牌桌</span><span>' +
    (playing ? '第 ' + state.round + ' / ' + state.settings.rounds + ' 轮' : '双人对局') +
    '</span></div><div class="felt"><div class="felt-head"><div><h2>' + headings[phase] + '</h2><p>' + notes[phase] +
    '</p></div>' + (timed ? '<div class="clock"><span>' + (phase === 'memory' ? '记牌倒计时' : '选牌倒计时') + '</span><strong id="timer" role="timer"></strong></div>' : '') +
    '</div><div class="card-grid" aria-label="九张记忆牌">' + allCards(state, picking) +
    '</div><div class="felt-divider"><span></span><h3>公共牌</h3><span></span></div><div class="community" aria-label="三张公共牌">' +
    (state?.community ? state.community.map(face).join('') : '<span class="placeholder">?</span>'.repeat(3)) +
    '</div></div>';
  if (previousPick !== undefined && picking) table.querySelector('[data-pick="' + previousPick + '"]')?.focus({ preventScroll: true });
  updateTimer();
}

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, character => entities[character]);
}

function playerLabel(index) {
  const seat = index === 0 ? 'A' : 'B';
  const name = state?.players[index]?.name;
  return name ? escapeHtml(name) + '（' + seat + '）' : '玩家 ' + seat;
}

function players() {
  return '<section class="panel seats"><h2>同桌玩家</h2>' + [0, 1].map(index => {
    const seat = state?.players[index];
    const status = !seat ? '空座' : state.phase === 'lobby' ? (seat.ready ? '已准备' : '未准备') : '累计分';
    return '<div class="seat"><span class="seat-icon seat-' + index + '" aria-hidden="true">' + (index === 0 ? '♠' : '♥') +
      '</span><div><strong>' + playerLabel(index) + '</strong>' +
      (state?.you === index ? '<small>你</small>' : '') + '<div class="seat-status">' + status + '</div></div>' +
      (state?.phase !== 'lobby' && seat ? '<b class="score">' + seat.score + '</b>' : '') + '</div>';
  }).join('') + '</section>';
}

function selectOptions(items) {
  return items.map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('');
}

function updateOpponentStatus() {
  const output = $('#opponent-status');
  if (!output) return;
  const confirmed = state.players[1 - state.you].confirmed;
  const message = confirmed ? '对方已确认手牌' : '对方正在选牌';
  if (output.textContent !== message) {
    output.textContent = message;
    output.classList.toggle('confirmed', confirmed);
  }
}

function selection() {
  const locked = state.ownSubmission;
  const publicJoker = state.community.some(card => card[0] === 'X');
  return '<section class="panel"><h2>你的选牌</h2>' +
    (locked ? '<p>已确认位置 ' + locked.picks.map(index => index + 1).join('、') + '。</p>' :
      '<p id="opponent-status" class="opponent-status" role="status"></p>' +
      '<p id="picked">' + pickedSummary() + '</p>' +
      (state.settings.jokers ? '<fieldset><legend>声明王' + (publicJoker ? '（必填）' : '（手牌用到王时填写）') +
        '</legend><div class="selects"><label>点数<select id="rank"><option value="">选择点数</option>' +
        selectOptions([...('23456789TJQKA')].map(key => [key, ranks[key]])) + '</select></label><label>花色<select id="suit"><option value="">选择花色</option>' +
        selectOptions(Object.entries(suits).map(([key, value]) => [key, value[0] + ' ' + value[1]])) +
        '</select></label></div></fieldset>' : '') +
      '<button type="button" class="button primary wide" data-action="confirm" ' +
      (picks.length !== 2 ? 'disabled' : '') + '>确认手牌</button><p id="confirm-error" class="inline-error" role="status" hidden></p>') + '</section>';
}

function pickedSummary() {
  return picks.length ? '已选位置 ' + picks.map(index => index + 1).join('、') + '（' + picks.length + ' / 2）' : '在左侧牌桌选择两个位置。';
}

function formatTime(milliseconds) {
  return milliseconds === null ? '—' : (milliseconds / 1000).toFixed(2) + ' 秒';
}

function renderMatchSummary() {
  matchSummary.hidden = state?.phase !== 'finished';
  if (matchSummary.hidden) {
    matchSummary.innerHTML = '';
    return;
  }
  const stats = state.matchStats;
  const totals = state.players.map(player => player.score);
  const ending = totals[0] === totals[1] ? '本局平手' : playerLabel(totals[0] > totals[1] ? 0 : 1) + '赢了！';
  const bestTime = Math.min(...stats.map(player => player.bestTimeMs ?? Infinity));
  const fastestPlayers = stats.flatMap((player, index) => player.bestTimeMs === bestTime ? [playerLabel(index)] : []);
  const rows = [
    ['总分', totals],
    ['最先确认手牌', stats.map(player => player.firstCount + ' 次')],
    ['个人最快确认', stats.map(player => formatTime(player.bestTimeMs))],
    ['平均确认用时', stats.map(player => formatTime(player.averageTimeMs))],
    ['达到全场最强牌型', stats.map(player => player.bestHandCount + ' 次')],
    ['实际获得速度分', stats.map(player => player.speedPoints + ' 分')],
    ['超时弃权', stats.map(player => player.timeouts + ' 次')],
  ];
  const fastest = fastestPlayers.length
    ? '<p class="match-fastest"><strong>全场最快</strong> ' + fastestPlayers.join('、') + ' · ' + formatTime(bestTime) + '</p>'
    : '';
  matchSummary.innerHTML = '<div class="match-banner"><h2 id="match-winner">' + ending + '</h2><p>' +
    totals.join(' : ') + ' <span>· 共 ' + state.round + ' 轮</span></p>' + fastest + '</div>' +
    '<table><caption>整局统计</caption><thead><tr><th scope="col">项目</th><th scope="col">' + playerLabel(0) +
    '</th><th scope="col">' + playerLabel(1) + '</th></tr></thead><tbody>' +
    rows.map(([label, values]) => '<tr><th scope="row">' + label + '</th><td>' + values[0] +
      '</td><td>' + values[1] + '</td></tr>').join('') + '</tbody></table>';
}

function resultPanel() {
  const { best, players: scores } = state.result;
  const finished = state.phase === 'finished';
  const summary = scores.map((entry, index) => {
    const selected = entry.submission;
    const hand = selected ? hands[selected.rank[0]] + ' · 位置 ' + selected.picks.map(position => position + 1).join('、') +
      (selected.declaration ? ' · 王作' + labelCard(selected.declaration) : '') : '超时弃权';
    const breakdown = (entry.reachedBest ? '全场最强' : '') +
      (entry.handPoints ? ' 牌力 +' + entry.handPoints : '') + (entry.speedPoints ? ' 速度 +' + entry.speedPoints : '');
    return '<div class="result-row"><div><strong>' + playerLabel(index) + '</strong><p>' + hand +
      '</p>' + (breakdown ? '<small>' + breakdown + '</small>' : '') + '</div><b>+' + entry.points + '</b></div>';
  }).join('');
  const controls = finished
    ? '<button type="button" class="button primary wide" data-action="rematch">再开一局</button>'
    : '<button type="button" class="button primary wide" data-action="next">开始下一轮</button>' +
      '<button type="button" class="button outline wide" data-action="rematch">新游戏</button>';
  return '<section class="panel results"><h2>' + (finished ? '最后一轮得分' : '本轮得分') + '</h2>' + summary +
    '<div class="best-hand"><strong>全场最强 · ' + hands[best.rank[0]] + '</strong><p>位置 ' +
      best.picks.map(index => index + 1).join('、') + (best.declaration ? ' · 王作' + labelCard(best.declaration) : '') +
    '</p><div>' + best.hand.map(card => '<span class="' + (['H', 'D'].includes(card[1]) ? 'red' : '') + '">' + ranks[card[0]] + suits[card[1]][0] + '</span>').join('') +
    '</div></div>' +
    (state.you === 0 ? controls :
      '<p>' + (finished ? '等待房主再开一局。' : '等待房主开始下一轮。') + '</p>') + '</section>';
}

function lobbyStartHint() {
  if (settingsDraft) return '请先保存修改。保存后，两位玩家需要重新勾选「参加本局」。';
  if (!state.players.every(player => player?.ready)) return '两位玩家都勾选「参加本局」后即可开始。';
  return '';
}

function lobby() {
  const host = state.you === 0;
  const settings = settingsDraft ?? state.settings;
  const startHint = lobbyStartHint();
  const marks = settingRows.map(([key, label, unit, min, max]) => '<label class="setting-row"><span>' + label +
    '</span><span class="setting-value">' + (host ? '<input type="number" inputmode="numeric" required name="' + key +
      '" min="' + min + '" max="' + max + '" value="' + (Number.isFinite(settings[key]) ? settings[key] : '') + '">' :
      '<strong>' + settings[key] + '</strong>') + '<small>' + unit + '</small></span></label>').join('');
  return '<section class="panel lobby"><div class="panel-heading"><h2>房间设置</h2><button class="button outline" type="button" data-action="copy">复制邀请</button></div>' +
    '<form id="settings" class="settings">' + marks +
    '<label class="setting-row option"><span><strong>启用大小王</strong><small>每轮最多出现一张王</small></span><input type="checkbox" name="jokers" ' +
    (settings.jokers ? 'checked ' : '') + (host ? '' : 'disabled') + '></label>' +
    (host ? '<button type="submit" class="button outline wide" ' + (!settingsDraft ? 'disabled' : '') + '>保存设置</button>' : '') +
    '</form><form class="player-name" id="player-name"><label for="nickname">你的昵称 <small>（选填）</small></label>' +
    '<div><input type="text" id="nickname" name="nickname" maxlength="24" autocomplete="nickname" value="' +
    escapeHtml(nameDraft ?? (state.players[state.you].name ?? '')) + '"><button type="submit" class="button outline">保存昵称</button></div></form>' +
    '<label class="ready-row"><input type="checkbox" id="ready" ' + (state.players[state.you].ready ? 'checked' : '') +
    '><span>参加本局</span></label>' +
    (host ? '<button type="button" class="button primary wide" data-action="start" aria-describedby="start-hint" ' +
      (startHint ? 'disabled' : '') + '>开始游戏</button><p id="start-hint" class="lobby-wait" role="status"' +
      (startHint ? '' : ' hidden') + '>' + startHint + '</p>' : '<p class="lobby-wait">勾选后，等待房主开始游戏。</p>') + '</section>';
}

function landing() {
  if (roomError || (roomParam && !roomId)) {
    return '<section class="panel entry"><span class="entry-icon" aria-hidden="true">♠</span><h2>无法进入房间</h2><p>' +
      (roomError || '邀请链接格式有误。') + '</p><a class="button primary wide" href="/">返回首页</a></section>';
  }
  return '<section class="panel entry"><span class="entry-icon" aria-hidden="true">♠</span><h2>' +
    (roomId ? '加入好友的牌桌' : '开一桌') + '</h2><p>' + (roomId ? '加入后，勾选「参加本局」即可准备。' :
      '创建房间，把邀请链接发给朋友。进入同一个房间就能开始。') + '</p><button class="button primary wide" type="button" data-action="' +
    (roomId ? 'join' : 'create') + '">' + (roomId ? '加入房间' : '创建房间') + '</button></section>';
}

function render() {
  renderMatchSummary();
  renderTable();
  const phase = state?.phase;
  document.body.dataset.screen = phase ?? 'lobby';
  sidebar.innerHTML = state ? (phase === 'lobby' ? lobby() + players() :
    phase === 'pick' ? selection() + players() :
    phase === 'reveal' || phase === 'finished' ? resultPanel() + players() : players()) : landing();
  const tag = $('#room-tag');
  tag.hidden = !roomId;
  tag.textContent = roomId ? '房间 · ' + roomId : '';
  if ($('#rank')) $('#rank').value = rank;
  if ($('#suit')) $('#suit').value = suit;
  renderNotice();
  document.body.setAttribute('aria-busy', String(busy));
}

function ownToken() {
  return roomId ? storage.getItem(seatKey()) : null;
}

async function poll() {
  if (!roomId || !ownToken() || busy) return;
  const epoch = pollEpoch;
  try {
    const result = await api('state', ownToken());
    if (epoch !== pollEpoch) return;
    if (issueKind === 'network') showIssue();
    accept(result);
  } catch (error) {
    if (epoch !== pollEpoch) return;
    if (error.code === 'ROOM_MISSING' || error.code === 'SEAT_REQUIRED') {
      storage.removeItem(seatKey());
      state = null;
      roomError = error.code === 'ROOM_MISSING' ? '房间不存在或已过期，请向房主索取新的邀请链接。' : '';
      showIssue();
      render();
    } else {
      showIssue('连接暂时中断，正在重试。服务器倒计时仍在继续。', 'network');
    }
  }
}

async function mutate(action, body = {}) {
  if (busy) return;
  busy = true;
  pollEpoch++;
  showIssue();
  document.body.setAttribute('aria-busy', 'true');
  let responseReceived = false;
  try {
    let token = ownToken();
    if (action === 'create') {
      token = storage.getItem(homeTokenKey) ?? newToken();
      storage.setItem(homeTokenKey, token);
    } else if (action === 'join' && !token) {
      token = storage.getItem(seatKey() + ':pending') ?? newToken();
      storage.setItem(seatKey() + ':pending', token);
    }
    const result = await api(action, token, body);
    responseReceived = true;
    if (action === 'create' || action === 'join') {
      roomId = result.data.id;
      storage.setItem(seatKey(), token);
      storage.removeItem(seatKey() + ':pending');
      storage.removeItem(homeTokenKey);
    }
    if (action === 'create') {
      locationUrl.searchParams.set('room', roomId);
      history.replaceState(null, '', locationUrl);
    }
    if (action === 'name' && nameDraft === body.name) {
      nameDraft = null;
      screenSignature = '';
    }
    if (action === 'settings') {
      settingsDraft = null;
      screenSignature = '';
    }
    accept(result);
  } catch (error) {
    if (responseReceived) {
      console.error('Failed to update the game after ' + action, error);
      showIssue('服务器已处理操作，但页面更新失败。请刷新页面。');
    } else {
      showIssue(error.code ? error.message : '提交失败，请检查连接后重试。', action === 'confirm' ? 'confirm' : 'error');
    }
    if (action === 'ready') render();
  } finally {
    busy = false;
    document.body.setAttribute('aria-busy', 'false');
  }
}

async function copyLink() {
  const link = new URL('/', location.origin);
  link.searchParams.set('room', roomId);
  try {
    await navigator.clipboard.writeText(link.href);
    showIssue('邀请链接已复制。', 'success');
  } catch {
    // Clipboard access requires a secure context; LAN http still supports selecting the URL.
    window.prompt('复制这个邀请链接发给朋友', link.href);
  }
}

table.addEventListener('click', event => {
  const button = event.target.closest('[data-pick]');
  if (!button || busy) return;
  const index = Number(button.dataset.pick);
  if (picks.includes(index)) picks = picks.filter(pick => pick !== index);
  else if (picks.length < 2) picks.push(index);
  else return;
  button.setAttribute('aria-pressed', String(picks.includes(index)));
  $('#picked').textContent = pickedSummary();
  $('[data-action="confirm"]').disabled = picks.length !== 2;
  if (issueKind === 'confirm') showIssue();
});

sidebar.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'copy') return void copyLink();
  if (action === 'confirm') {
    return void mutate(action, { roundKey: state.roundKey, picks, declaration: rank && suit ? rank + suit : null });
  }
  if (action === 'rematch') {
    if (busy) return;
    if (state.phase === 'reveal' && !window.confirm('要开启新游戏吗？这场对局的累计分数会清零，两位玩家会回到房间设置。')) return;
    return void mutate(action, { roundKey: state.roundKey });
  }
  if (action === 'next') return void mutate(action, { roundKey: state.roundKey });
  if (action) void mutate(action);
});

sidebar.addEventListener('input', event => {
  const target = event.target;
  if (target.id === 'nickname') nameDraft = target.value;
  if (target.id === 'rank') rank = target.value;
  if (target.id === 'suit') suit = target.value;
  if ((target.id === 'rank' || target.id === 'suit') && issueKind === 'confirm') showIssue();
  if (target.form?.id !== 'settings') return;
  const form = target.form;
  const edited = Object.fromEntries(settingRows.map(([key]) => [key, form.elements[key].valueAsNumber]));
  edited.jokers = form.elements.jokers.checked;
  settingsDraft = Object.keys(edited).some(key => edited[key] !== state.settings[key]) ? edited : null;

  const hint = lobbyStartHint();
  form.querySelector('button[type="submit"]').disabled = !settingsDraft;
  $('[data-action="start"]').disabled = Boolean(hint);
  $('#start-hint').textContent = hint;
  $('#start-hint').hidden = !hint;
});

sidebar.addEventListener('change', event => {
  if (event.target.id === 'ready') {
    if (busy) event.target.checked = state.players[state.you].ready;
    else void mutate('ready', { ready: event.target.checked });
  }
});

sidebar.addEventListener('submit', event => {
  if (event.target.id === 'player-name') {
    event.preventDefault();
    const name = event.target.elements.nickname.value;
    nameDraft = name;
    void mutate('name', { name });
  } else if (event.target.id === 'settings') {
    event.preventDefault();
    if (settingsDraft) void mutate('settings', settingsDraft);
  }
});

$('#rules-button').addEventListener('click', () => $('#rules').showModal());
render();
async function repeatPoll() {
  await poll();
  setTimeout(repeatPoll, 400);
}
void repeatPoll();
setInterval(updateTimer, 180);
