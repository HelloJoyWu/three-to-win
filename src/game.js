/**
 * Three to Win 純規則邏輯（不含網路、房間）。
 *
 * 規則：
 * - 3×3 棋盤，O、X 輪流落子，O 先手。
 * - 每位玩家最多保留 3 子；放第 4 子時移除自己最早的一子。
 * - 只能下在當下的空格（即將消失的那子仍佔著格子，不能直接下在上面）。
 * - 放置並移除後，才判斷落子者是否連成一線。
 * - 不設平手，直到有人獲勝；獲勝後停止落子。
 *
 * 同一份檔案給 Node（require）與瀏覽器（window.ThreeToWinGame）共用。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ThreeToWinGame = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const SIZE = 9;
const MAX_PIECES = 3;
const SYMBOLS = Object.freeze(['O', 'X']);
const LINES = Object.freeze([
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // 橫
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // 直
  [0, 4, 8], [2, 4, 6],            // 斜
]);

function other(symbol) {
  return symbol === 'O' ? 'X' : 'O';
}

function createGame() {
  return {
    board: Array(SIZE).fill(null),
    // 每位玩家的棋子位置，依落子先後排列；[0] 是最早的一子
    pieces: { O: [], X: [] },
    turn: 'O',
    winner: null,
    winLine: null,
    history: [],
  };
}

/** 該玩家「下一手會被移除」的棋子位置；未滿 3 子時為 null。 */
function nextToVanish(game, symbol) {
  const queue = game.pieces[symbol];
  return queue.length >= MAX_PIECES ? queue[0] : null;
}

function findWinLine(board, symbol) {
  return LINES.find((line) => line.every((i) => board[i] === symbol)) || null;
}

function fail(code) {
  return { ok: false, error: code };
}

/**
 * 嘗試落子。不修改傳入的 game，成功時回傳新的 game。
 * @returns {{ok: true, game: object, move: object} | {ok: false, error: string}}
 */
function applyMove(game, symbol, index) {
  if (!SYMBOLS.includes(symbol)) return fail('INVALID_PLAYER');
  if (game.winner) return fail('GAME_OVER');
  if (game.turn !== symbol) return fail('NOT_YOUR_TURN');
  if (!Number.isInteger(index) || index < 0 || index >= SIZE) return fail('INVALID_CELL');
  if (game.board[index] !== null) return fail('CELL_OCCUPIED');

  const board = game.board.slice();
  const pieces = { O: game.pieces.O.slice(), X: game.pieces.X.slice() };

  board[index] = symbol;
  pieces[symbol].push(index);

  let removed = null;
  if (pieces[symbol].length > MAX_PIECES) {
    removed = pieces[symbol].shift();
    board[removed] = null;
  }

  // 只有落子者的棋子有變動；對手若早已連線，遊戲早就結束了
  const winLine = findWinLine(board, symbol);
  const move = { n: game.history.length + 1, symbol, index, removed };

  return {
    ok: true,
    move,
    game: {
      board,
      pieces,
      turn: winLine ? null : other(symbol),
      winner: winLine ? symbol : null,
      winLine,
      history: [...game.history, move],
    },
  };
}

return {
  SIZE,
  MAX_PIECES,
  SYMBOLS,
  LINES,
  other,
  createGame,
  nextToVanish,
  findWinLine,
  applyMove,
};
});
