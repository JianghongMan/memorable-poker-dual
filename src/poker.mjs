import { randomInt } from 'node:crypto';

export const RANKS = '23456789TJQKA';
export const SUITS = 'SHDC';
export const DECK = [...RANKS].flatMap(rank => [...SUITS].map(suit => rank + suit));
export const JOKERS = ['X1', 'X2'];
export const HAND_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺', '皇家同花顺'];

function shuffle(cards, integer) {
  for (let index = cards.length - 1; index > 0; index--) {
    const other = integer(index + 1);
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}

export function deal(jokers, integer = randomInt) {
  const cards = shuffle([...DECK], integer);
  // Restrict the deal to at most one Joker while preserving the same marginal
  // chance (12/54) for each of the 54 cards, including each individual Joker.
  if (jokers && integer(9) < 4) {
    cards.length = 11;
    cards.splice(integer(12), 0, JOKERS[integer(2)]);
  } else {
    cards.length = 12;
  }
  return { memory: cards.slice(0, 9), community: cards.slice(9) };
}

export function rankHand(cards) {
  const values = cards.map(card => RANKS.indexOf(card[0]) + 2).sort((a, b) => b - a);
  const flush = cards.every(card => card[1] === cards[0][1]);
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const groups = [...counts].sort(([rankA, countA], [rankB, countB]) => countB - countA || rankB - rankA);
  const [major, minor] = groups;
  let straight = 0;
  if (groups.length === 5) {
    if (values[0] - values[4] === 4) straight = values[0];
    else if (values.join(',') === '14,5,4,3,2') straight = 5;
  }

  if (flush && straight === 14) return [9];
  if (flush && straight) return [8, straight];
  if (major[1] === 4) return [7, major[0], minor[0]];
  if (major[1] === 3 && minor[1] === 2) return [6, major[0], minor[0]];
  if (flush) return [5, ...values];
  if (straight) return [4, straight];
  if (major[1] === 3) return [3, ...groups.map(([rank]) => rank)];
  if (major[1] === 2) return [minor[1] === 2 ? 2 : 1, ...groups.map(([rank]) => rank)];
  return [0, ...values];
}

export function compareHands(left, right) {
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

export function allowedDeclarations({ memory, community }) {
  const dealt = new Set([...memory, ...community]);
  return DECK.filter(card => !dealt.has(card));
}

export function bestHand(board) {
  const allowed = allowedDeclarations(board);
  let best;
  for (let first = 0; first < board.memory.length - 1; first++) {
    for (let second = first + 1; second < board.memory.length; second++) {
      const cards = [board.memory[first], board.memory[second], ...board.community];
      const candidates = cards.some(card => JOKERS.includes(card)) ? allowed : [null];
      for (const declaration of candidates) {
        const hand = cards.map(card => JOKERS.includes(card) ? declaration : card);
        const rank = rankHand(hand);
        if (!best || compareHands(rank, best.rank) > 0) {
          best = { rank, picks: [first, second], declaration, hand };
        }
      }
    }
  }
  return best;
}

export function scoreRound(submissions, bestRank) {
  const [first, second] = submissions;
  const best = submissions.map(entry => Boolean(entry && compareHands(entry.rank, bestRank) === 0));
  const firstConfirm = first && second ? (first.order < second.order ? 0 : 1)
    : first ? 0 : second ? 1 : null;
  const points = [0, 0];
  const speed = [0, 0];
  if (firstConfirm === null) return { best, points, speed };
  if (best[0] !== best[1]) {
    const winner = best.indexOf(true);
    points[winner] = 3;
    if (winner === firstConfirm) speed[winner] = 1;
  } else {
    const stronger = !second ? 1 : !first ? -1 : compareHands(first.rank, second.rank);
    if (stronger) points[stronger > 0 ? 0 : 1] = 2;
    speed[firstConfirm] = 1;
  }
  return { best, points, speed };
}
