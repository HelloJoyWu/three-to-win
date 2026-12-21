'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGame, applyMove, nextToVanish } = require('../src/game');

function playAll(moves) {
  let g = createGame();
  for (const [sym, idx] of moves) {
    const r = applyMove(g, sym, idx);
    assert.equal(r.ok, true, `move ${sym}@${idx} failed: ${r.error}`);
    g = r.game;
  }
  return g;
}

test('O 先手，輪流落子', () => {
  const g = createGame();
  assert.equal(applyMove(g, 'X', 0).error, 'NOT_YOUR_TURN');
  const r = applyMove(g, 'O', 4);
  assert.equal(r.ok, true);
  assert.equal(r.game.turn, 'X');
});

test('不能下在已佔用的格子（包含即將消失的棋子）', () => {
  // O: 0,1,5  X: 3,4,8 → 輪到 O，O 最早的 0 即將消失但仍佔格
  const g = playAll([['O', 0], ['X', 3], ['O', 1], ['X', 4], ['O', 5], ['X', 8]]);
  assert.equal(nextToVanish(g, 'O'), 0);
  assert.equal(applyMove(g, 'O', 0).error, 'CELL_OCCUPIED');
  assert.equal(applyMove(g, 'O', 3).error, 'CELL_OCCUPIED');
});

test('放第四子時移除自己最早的一子', () => {
  const g = playAll([['O', 0], ['X', 3], ['O', 1], ['X', 4], ['O', 5], ['X', 8]]);
  const r = applyMove(g, 'O', 6);
  assert.equal(r.ok, true);
  assert.equal(r.move.removed, 0);
  assert.equal(r.game.board[0], null);
  assert.deepEqual(r.game.pieces.O, [1, 5, 6]);
  assert.equal(r.game.board.filter((v) => v === 'O').length, 3);
});

test('先移除再判斷勝負：被移除的棋子不計入連線', () => {
  // O: 0,3,8  X: 1,2,5 → O 下 6：移除 0，剩 3,8,6，沒有連線
  let g = playAll([['O', 0], ['X', 1], ['O', 3], ['X', 2], ['O', 8], ['X', 5]]);
  let r = applyMove(g, 'O', 6);
  assert.equal(r.game.winner, null, '0,3,6 在移除 0 之後不應算連線');
  assert.equal(r.move.removed, 0);

  // X 有 1,2,5，下 7：移除 1 → 2,5,7 無連線
  r = applyMove(r.game, 'X', 7);
  assert.equal(r.game.winner, null);
  // O 有 3,8,6，下 0：移除 3 → 8,6,0 無連線
  r = applyMove(r.game, 'O', 0);
  assert.equal(r.game.winner, null);
});

test('移除後形成三連線即獲勝，並停止落子', () => {
  const g = playAll([
    ['O', 0], ['X', 4], // O0 X4
    ['O', 1], ['X', 6], // O0,1 X4,6
    ['O', 8], ['X', 3], // O0,1,8 X4,6,3
  ]);
  // O 下 2：移除 0 → O 1,8,2 → 無連線
  let r = applyMove(g, 'O', 2);
  assert.equal(r.game.winner, null);
  // X 下 5：移除 4 → X 6,3,5 → 無（3,4,5 中 4 已移除）
  r = applyMove(r.game, 'X', 5);
  assert.equal(r.game.winner, null);
  // O 下 0：移除 1 → O 8,2,0 無
  r = applyMove(r.game, 'O', 0);
  assert.equal(r.game.winner, null);
  // X 下 4：移除 6 → X 3,5,4 → 3-4-5 連線
  r = applyMove(r.game, 'X', 4);
  assert.equal(r.game.winner, 'X');
  assert.deepEqual(r.game.winLine, [3, 4, 5]);
  assert.equal(r.game.turn, null);
  assert.equal(applyMove(r.game, 'O', 1).error, 'GAME_OVER');
});

test('前三子直接連線即獲勝', () => {
  const g = playAll([['O', 0], ['X', 3], ['O', 1], ['X', 4]]);
  const r = applyMove(g, 'O', 2);
  assert.equal(r.game.winner, 'O');
  assert.deepEqual(r.game.winLine, [0, 1, 2]);
});

test('拒絕無效格子與玩家', () => {
  const g = createGame();
  for (const bad of [-1, 9, 1.5, '4', null, undefined]) {
    assert.equal(applyMove(g, 'O', bad).error, 'INVALID_CELL');
  }
  assert.equal(applyMove(g, 'Z', 0).error, 'INVALID_PLAYER');
});

test('applyMove 不修改原本的狀態', () => {
  const g = createGame();
  applyMove(g, 'O', 4);
  assert.equal(g.board[4], null);
  assert.equal(g.history.length, 0);
});
