import { randomBytes } from 'node:crypto';
import { allowedDeclarations, bestHand, deal, JOKERS, rankHand, scoreRound } from './poker.mjs';

export const DEFAULTS = Object.freeze({ memorySeconds: 15, pickSeconds: 180, rounds: 5, jokers: false });
export const LIMITS = Object.freeze({ memorySeconds: [1, 300], pickSeconds: [1, 900], rounds: [1, 50] });
const ROOM_TTL = 12 * 60 * 60 * 1000;

export class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function reject(status, code, message) {
  throw new GameError(status, code, message);
}

function matchStats() {
  return { firstCount: 0, bestTimeMs: null, totalTimeMs: 0, confirmations: 0, bestHandCount: 0, speedPoints: 0 };
}

function player(token) {
  return { token, name: '', ready: false, score: 0, stats: matchStats() };
}

function startRound(room, now, boardFactory) {
  room.phase = 'memory';
  room.round += 1;
  room.roundKey = randomBytes(12).toString('base64url');
  room.board = boardFactory(room.settings.jokers);
  room.deadline = now + room.settings.memorySeconds * 1000;
  room.submissions = [null, null];
  room.order = 0;
  room.result = null;
}

function reveal(room, elapsedAt) {
  const best = bestHand(room.board);
  const { best: reachedBest, points, speed } = scoreRound(room.submissions, best.rank);
  const players = room.players.map((player, index) => {
    const change = points[index] + speed[index];
    player.score += change;
    const submission = room.submissions[index];
    const stats = player.stats;
    stats.speedPoints += speed[index];
    if (reachedBest[index]) stats.bestHandCount++;
    if (submission) {
      if (submission.order === 1) stats.firstCount++;
      stats.confirmations++;
      stats.totalTimeMs += submission.elapsedMs;
      stats.bestTimeMs = Math.min(stats.bestTimeMs ?? Infinity, submission.elapsedMs);
    }
    return {
      submission,
      reachedBest: reachedBest[index],
      handPoints: points[index],
      speedPoints: speed[index],
      points: change,
    };
  });
  room.result = { best, players };
  room.deadline = null;
  room.phase = room.round === room.settings.rounds ? 'finished' : 'reveal';
  // Retain this timestamp for debugging elapsed-time transitions without storing client timestamps.
  room.revealedAt = elapsedAt;
}

function advance(room, now) {
  if (room.phase === 'memory' && now >= room.deadline) {
    room.phase = 'pick';
    room.deadline += room.settings.pickSeconds * 1000;
  }
  if (room.phase === 'pick' && now >= room.deadline) reveal(room, room.deadline);
}

function view(room, index, now) {
  const revealed = room.phase === 'reveal' || room.phase === 'finished';
  return {
    id: room.id,
    you: index,
    serverTime: now,
    phase: room.phase,
    round: room.round,
    roundKey: room.roundKey ?? null,
    deadline: room.deadline,
    settings: room.settings,
    players: room.players.map((person, seat) => person && ({
      name: person.name,
      ready: person.ready,
      score: person.score,
      confirmed: Boolean(room.submissions[seat]),
    })),
    memory: room.phase === 'memory' || revealed ? room.board.memory : null,
    community: room.phase === 'pick' || revealed ? room.board.community : null,
    ownSubmission: room.submissions[index] ? { picks: room.submissions[index].picks } : null,
    result: revealed ? room.result : null,
    matchStats: room.phase === 'finished' ? room.players.map(({ stats }) => ({
      firstCount: stats.firstCount,
      bestTimeMs: stats.bestTimeMs,
      averageTimeMs: stats.confirmations ? stats.totalTimeMs / stats.confirmations : null,
      bestHandCount: stats.bestHandCount,
      speedPoints: stats.speedPoints,
      timeouts: room.round - stats.confirmations,
    })) : null,
  };
}

export function createRooms({ clock = Date.now, boardFactory = deal } = {}) {
  const rooms = new Map();

  function get(id) {
    const room = rooms.get(id);
    const now = clock();
    if (!room || now - room.touched >= ROOM_TTL) {
      rooms.delete(id);
      reject(404, 'ROOM_MISSING', '房间不存在或已过期。');
    }
    return { room, now };
  }

  return {
    create(token) {
      const now = clock();
      // A retried create from the same client keeps its original seat and room.
      for (const room of rooms.values()) {
        if (room.players[0].token === token && now - room.touched < ROOM_TTL) {
          return view(room, 0, now);
        }
      }
      const id = randomBytes(9).toString('base64url');
      const room = {
        id, phase: 'lobby', settings: { ...DEFAULTS }, round: 0, touched: now,
        players: [player(token), null], submissions: [null, null], deadline: null,
      };
      rooms.set(id, room);
      return view(room, 0, now);
    },

    request(id, token, action, payload = {}) {
      const { room, now } = get(id);
      let index = room.players.findIndex(person => person?.token === token);

      if (index < 0 && action === 'join') {
        if (room.phase !== 'lobby' || room.players[1]) {
          reject(409, 'ROOM_FULL', '这个房间的两个座位都已占用。');
        }
        index = 1;
        room.players[index] = player(token);
      }
      if (index < 0) reject(401, 'SEAT_REQUIRED', '请先加入这个房间。');
      advance(room, now);
      room.touched = now;
      const hostOnly = ['settings', 'start', 'next', 'rematch'].includes(action);
      if (hostOnly && index !== 0) reject(403, 'HOST_ONLY', '只有房主可以进行这个操作。');

      switch (action) {
        case 'state':
        case 'join':
          break;
        case 'name': {
          if (room.phase !== 'lobby') reject(409, 'PHASE', '请在开局前设置昵称。');
          const name = typeof payload.name === 'string' ? payload.name.trim() : null;
          if (name === null || name.length > 24 || /[\x00-\x1f\x7f]/.test(name)) {
            reject(400, 'NAME', '请填写 24 字符以内的单行昵称。');
          }
          room.players[index].name = name;
          break;
        }
        case 'ready':
          if (room.phase !== 'lobby') reject(409, 'PHASE', '本局已经开始。');
          if (typeof payload.ready !== 'boolean') reject(400, 'READY', '参赛选项无效。');
          room.players[index].ready = payload.ready;
          break;
        case 'settings': {
          if (room.phase !== 'lobby') reject(409, 'PHASE', '开局后无法修改设置。');
          const settings = {};
          for (const [key, [min, max]] of Object.entries(LIMITS)) {
            const value = payload[key];
            if (!Number.isInteger(value) || value < min || value > max) {
              reject(400, 'SETTINGS', '请填写范围内的整数。');
            }
            settings[key] = value;
          }
          if (typeof payload.jokers !== 'boolean') reject(400, 'SETTINGS', '大小王选项无效。');
          if (Object.keys(settings).some(key => settings[key] !== room.settings[key])
              || payload.jokers !== room.settings.jokers) {
            room.settings = { ...settings, jokers: payload.jokers };
            for (const person of room.players) if (person) person.ready = false;
          }
          break;
        }
        case 'start':
          if (room.phase !== 'lobby' || !room.players.every(person => person?.ready)) {
            reject(409, 'NOT_READY', '两位玩家都勾选参加后即可开始。');
          }
          startRound(room, now, boardFactory);
          break;
        case 'confirm': {
          if (payload.roundKey !== room.roundKey) reject(409, 'ROUND', '已经进入新的回合。');
          if (room.submissions[index]) break;
          if (room.phase !== 'pick') reject(409, 'PHASE', '本轮选牌时间已结束。');
          const picks = payload.picks;
          if (!Array.isArray(picks) || picks.length !== 2 || picks[0] === picks[1] ||
              !picks.every(pick => Number.isInteger(pick) && pick >= 0 && pick < 9)) {
            reject(400, 'PICKS', '请选择两张不同位置的记忆牌。');
          }
          const pocket = picks.map(pick => room.board.memory[pick]);
          const original = [...pocket, ...room.board.community];
          let declaration = null;
          if (original.some(card => JOKERS.includes(card))) {
            if (!payload.declaration) reject(400, 'JOKER_REQUIRED', '你的五张牌里有王，请填写点数和花色。');
            if (!allowedDeclarations(room.board).includes(payload.declaration)) {
              reject(400, 'JOKER_INVALID', '王的选择不合法。请在倒计时内重选。');
            }
            declaration = payload.declaration;
          }
          const hand = original.map(card => JOKERS.includes(card) ? declaration : card);
          const pickStartedAt = room.deadline - room.settings.pickSeconds * 1000;
          room.submissions[index] = {
            picks, pocket, declaration, hand, rank: rankHand(hand), order: ++room.order,
            elapsedMs: Math.max(0, now - pickStartedAt),
          };
          if (room.submissions.every(Boolean)) reveal(room, now);
          break;
        }
        case 'next':
          if (room.phase !== 'reveal' || payload.roundKey !== room.roundKey) {
            reject(409, 'PHASE', '目前无法开始下一轮。');
          }
          startRound(room, now, boardFactory);
          break;
        case 'rematch':
          if (room.phase !== 'reveal' && room.phase !== 'finished') {
            reject(409, 'PHASE', '请在本轮结算后开启新游戏。');
          }
          if (payload.roundKey !== room.roundKey) reject(409, 'ROUND', '已经进入新的回合。');
          room.phase = 'lobby';
          room.round = 0;
          room.roundKey = null;
          room.board = null;
          room.result = null;
          room.submissions = [null, null];
          for (const person of room.players) Object.assign(person, { ready: false, score: 0, stats: matchStats() });
          break;
        default:
          reject(404, 'ACTION', '操作不存在。');
      }
      return view(room, index, now);
    },

    cleanup() {
      const now = clock();
      for (const [id, room] of rooms) {
        if (now - room.touched >= ROOM_TTL) rooms.delete(id);
      }
    },
  };
}
