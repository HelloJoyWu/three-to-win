'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/game');
const AI = require('../src/ai');

function play(moves) {
  let g = G.createGame();
  for (const [sym, i] of moves) g = G.applyMove(g, sym, i).game;
  return g;
}

// 固定亂數，讓測試結果可重現
function seeded(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

test('每個難度都只回傳合法的空格', () => {
  for (const level of AI.LEVELS) {
    let g = G.createGame();
    const rng = seeded(1);
    for (let n = 0; n < 60 && !g.winner; n++) {
      const i = AI.chooseMove(g, level, rng);
      assert.equal(g.board[i], null, `${level} 下在非空格 ${i}`);
      g = G.applyMove(g, g.turn, i).game;
    }
  }
});

test('遊戲結束後不再落子', () => {
  const g = play([['O', 0], ['X', 3], ['O', 1], ['X', 4], ['O', 2]]);
  assert.equal(AI.chooseMove(g, 'hard'), null);
});

test('普通、困難：能直接獲勝就獲勝', () => {
  // O 有 0、1，輪到 O → 下 2 獲勝
  const g = play([['O', 0], ['X', 3], ['O', 1], ['X', 4]]);
  for (const level of ['normal', 'hard']) assert.equal(AI.chooseMove(g, level, seeded(2)), 2);
});

test('普通、困難：會擋住對手的下一手獲勝', () => {
  // X 有 3、4，輪到 O；O 不擋 5 的話 X 下一手就贏
  const g = play([['O', 0], ['X', 3], ['O', 8], ['X', 4]]);
  for (const level of ['normal', 'hard']) {
    for (let k = 0; k < 10; k++) {
      const i = AI.chooseMove(g, level, seeded(k + 1));
      const after = G.applyMove(g, 'O', i).game;
      assert.equal(AI.winningMoves(after, 'X').length, 0, `${level} 選了 ${i}，沒擋住`);
    }
  }
});

test('困難：每一手在 500ms 內算完', () => {
  let g = G.createGame();
  const rng = seeded(3);
  for (let n = 0; n < 30 && !g.winner; n++) {
    const t = Date.now();
    const i = AI.chooseMove(g, 'hard', rng);
    assert.ok(Date.now() - t < 500);
    g = G.applyMove(g, g.turn, i).game;
  }
});

test('困難對簡單：絕大多數獲勝', () => {
  const rng = seeded(4);
  let wins = 0;
  for (let k = 0; k < 40; k++) {
    const hard = k % 2 ? 'O' : 'X';
    let g = G.createGame();
    for (let n = 0; n < 200 && !g.winner; n++) {
      g = G.applyMove(g, g.turn, AI.chooseMove(g, g.turn === hard ? 'hard' : 'easy', rng)).game;
    }
    if (g.winner === hard) wins++;
  }
  assert.ok(wins >= 36, `困難只贏了 ${wins}/40`);
});
