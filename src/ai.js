/**
 * Three to Win 電腦對手。Node（require）與瀏覽器（window.ThreeToWinAI）共用。
 *
 * 難度：
 *   easy   隨機落子；能直接獲勝時一半機率會抓住。
 *   normal 能贏就贏；否則避開「下完後對手下一手就能贏」的格子。
 *   hard   negamax + alpha-beta 搜尋 HARD_DEPTH 手，偏好較快的勝利、較慢的失敗。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./game'));
  else root.ThreeToWinAI = factory(root.ThreeToWinGame);
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  const LEVELS = ['easy', 'normal', 'hard'];
  const HARD_DEPTH = 8;
  const WIN = 1000;

  const legalMoves = (game) => game.board.reduce((a, v, i) => (v === null ? (a.push(i), a) : a), []);
  const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];

  function winningMoves(game, symbol) {
    if (game.winner || game.turn !== symbol) return [];
    return legalMoves(game).filter((i) => G.applyMove(game, symbol, i).game.winner === symbol);
  }

  /** 靜態評估，從輪到的一方（game.turn）角度。 */
  function evaluate(game) {
    const me = game.turn;
    const opp = G.other(me);
    // 各自下一手會消失的那子不算有效威脅
    const vanishMe = G.nextToVanish(game, me);
    const vanishOpp = G.nextToVanish(game, opp);
    let score = 0;
    for (const line of G.LINES) {
      let m = 0, o = 0;
      for (const i of line) {
        const v = game.board[i];
        if (v === me && i !== vanishMe) m++;
        else if (v === opp && i !== vanishOpp) o++;
      }
      if (o === 0) score += m === 2 ? 10 : m;
      if (m === 0) score -= o === 2 ? 10 : o;
    }
    return score;
  }

  function negamax(game, depth, alpha, beta) {
    // 上一手已獲勝 → 輪到的一方輸了；剩餘深度越大代表輸得越快，越糟
    if (game.winner) return -(WIN + depth);
    if (depth === 0) return evaluate(game);
    let best = -Infinity;
    for (const i of legalMoves(game)) {
      const v = -negamax(G.applyMove(game, game.turn, i).game, depth - 1, -beta, -alpha);
      if (v > best) best = v;
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
    return best;
  }

  function chooseMove(game, level = 'normal', rng = Math.random) {
    const me = game.turn;
    if (!me || game.winner) return null;
    const moves = legalMoves(game);
    if (!moves.length) return null;
    const wins = winningMoves(game, me);

    if (level === 'easy') {
      return wins.length && rng() < 0.5 ? pick(wins, rng) : pick(moves, rng);
    }
    if (wins.length) return pick(wins, rng);

    if (level === 'normal') {
      const opp = G.other(me);
      const safe = moves.filter((i) => winningMoves(G.applyMove(game, me, i).game, opp).length === 0);
      return pick(safe.length ? safe : moves, rng);
    }

    // hard：根節點逐一完整搜尋，同分的格子隨機挑，避免每局都一樣
    let best = -Infinity;
    let bestMoves = [];
    for (const i of moves) {
      const v = -negamax(G.applyMove(game, me, i).game, HARD_DEPTH - 1, -Infinity, Infinity);
      if (v > best) { best = v; bestMoves = [i]; }
      else if (v === best) bestMoves.push(i);
    }
    return pick(bestMoves, rng);
  }

  return { LEVELS, HARD_DEPTH, chooseMove, evaluate, winningMoves };
});
