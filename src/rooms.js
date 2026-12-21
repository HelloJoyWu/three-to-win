'use strict';

const crypto = require('node:crypto');
const { createGame, applyMove, nextToVanish, other } = require('./game');
const config = require('./config');

/**
 * 房間狀態機（不依賴 socket，方便測試）。
 *
 * status:
 *   waiting  等待第二位玩家或雙方準備
 *   playing  對局中
 *   paused   對局中有人斷線，暫停
 *   finished 已分出勝負（連線或對手離開認輸）
 */

function defaultCode() {
  const { ROOM_CODE_ALPHABET: abc, ROOM_CODE_LENGTH: len } = config;
  let code = '';
  for (let i = 0; i < len; i++) code += abc[crypto.randomInt(abc.length)];
  return code;
}

function defaultToken() {
  return crypto.randomBytes(16).toString('hex');
}

function fail(code) {
  return { ok: false, error: code };
}

class RoomManager {
  constructor({ generateCode = defaultCode, generateToken = defaultToken, now = Date.now } = {}) {
    this.rooms = new Map(); // code -> room
    this.tokenToCode = new Map(); // token -> code
    this.generateCode = generateCode;
    this.generateToken = generateToken;
    this.now = now;
  }

  normalizeCode(code) {
    return typeof code === 'string' ? code.trim().toUpperCase() : '';
  }

  getRoom(code) {
    return this.rooms.get(this.normalizeCode(code)) || null;
  }

  getRoomByToken(token) {
    const code = this.tokenToCode.get(token);
    return code ? this.rooms.get(code) || null : null;
  }

  findPlayer(room, token) {
    return room.players.find((p) => p.token === token) || null;
  }

  opponentOf(room, token) {
    return room.players.find((p) => p.token !== token) || null;
  }

  createRoom() {
    let code;
    do code = this.generateCode(); while (this.rooms.has(code));

    const token = this.generateToken();
    const room = {
      code,
      players: [{ token, isHost: true, symbol: 'O', ready: false, connected: true }],
      status: 'waiting',
      game: null,
      round: 0,
      rematchVotes: new Set(),
      result: null,
      notice: null,
      createdAt: this.now(),
    };
    this.rooms.set(code, room);
    this.tokenToCode.set(token, code);
    return { ok: true, room, token };
  }

  /** 加入房間；帶著該房間既有 token 時視為重新連線。 */
  joinRoom(rawCode, token) {
    const room = this.getRoom(rawCode);
    if (!room) return fail('ROOM_NOT_FOUND');

    const existing = token ? this.findPlayer(room, token) : null;
    if (existing) {
      existing.connected = true;
      if (room.status === 'paused' && room.players.every((p) => p.connected)) {
        room.status = 'playing';
        room.notice = { type: 'resumed', at: this.now() };
      }
      return { ok: true, room, token, rejoined: true };
    }

    if (room.players.length >= 2) return fail('ROOM_FULL');

    const host = room.players[0];
    const newToken = this.generateToken();
    room.players.push({
      token: newToken,
      isHost: false,
      symbol: other(host.symbol),
      ready: false,
      connected: true,
    });
    this.tokenToCode.set(newToken, room.code);

    // 上一位對手離開後，房間回到等待狀態迎接新玩家
    if (room.status !== 'waiting') this.resetToWaiting(room);
    room.notice = { type: 'opponent_joined', at: this.now() };
    return { ok: true, room, token: newToken, rejoined: false };
  }

  resetToWaiting(room) {
    room.status = 'waiting';
    room.game = null;
    room.result = null;
    room.rematchVotes.clear();
    for (const p of room.players) p.ready = false;
  }

  setReady(token, ready) {
    const room = this.getRoomByToken(token);
    if (!room) return fail('NOT_IN_ROOM');
    if (room.status !== 'waiting') return fail('INVALID_STATE');
    const player = this.findPlayer(room, token);
    player.ready = Boolean(ready);

    const canStart =
      room.players.length === 2 && room.players.every((p) => p.ready && p.connected);
    if (canStart) this.startGame(room);
    return { ok: true, room };
  }

  startGame(room) {
    room.round += 1;
    room.game = createGame();
    room.status = 'playing';
    room.result = null;
    room.rematchVotes.clear();
    room.notice = { type: 'game_started', at: this.now() };
  }

  move(token, index) {
    const room = this.getRoomByToken(token);
    if (!room) return fail('NOT_IN_ROOM');
    if (room.status === 'paused') return fail('GAME_PAUSED');
    if (room.status !== 'playing') return fail('INVALID_STATE');

    const player = this.findPlayer(room, token);
    const res = applyMove(room.game, player.symbol, index);
    if (!res.ok) return res;

    room.game = res.game;
    if (res.game.winner) {
      room.status = 'finished';
      room.result = { winner: res.game.winner, reason: 'line', winLine: res.game.winLine };
    }
    return { ok: true, room, move: res.move };
  }

  /** 再來一局：雙方都同意後開局，並交換 O、X（O 仍先手）。 */
  requestRematch(token) {
    const room = this.getRoomByToken(token);
    if (!room) return fail('NOT_IN_ROOM');
    if (room.status !== 'finished') return fail('INVALID_STATE');
    if (room.players.length < 2) return fail('OPPONENT_GONE');

    room.rematchVotes.add(token);
    if (room.players.every((p) => room.rematchVotes.has(p.token))) {
      for (const p of room.players) p.symbol = other(p.symbol);
      this.startGame(room);
    }
    return { ok: true, room };
  }

  /** 主動離開房間。對局中（含暫停）離開視為認輸。 */
  leave(token) {
    const room = this.getRoomByToken(token);
    if (!room) return fail('NOT_IN_ROOM');

    const opponent = this.opponentOf(room, token);
    const inGame = room.status === 'playing' || room.status === 'paused';

    room.players = room.players.filter((p) => p.token !== token);
    room.rematchVotes.delete(token);
    this.tokenToCode.delete(token);

    if (!opponent) {
      this.deleteRoom(room.code);
      return { ok: true, room: null, forfeit: false };
    }

    opponent.isHost = true; // 剩下的玩家成為房主
    if (inGame) {
      room.status = 'finished';
      room.result = { winner: opponent.symbol, reason: 'forfeit', winLine: null };
    } else if (room.status === 'waiting') {
      opponent.ready = false;
    }
    room.notice = { type: 'opponent_left', at: this.now() };
    return { ok: true, room, forfeit: inGame, opponentToken: opponent.token };
  }

  /** 連線中斷（非主動離開）：保留座位，對局中則暫停。 */
  disconnect(token) {
    const room = this.getRoomByToken(token);
    if (!room) return fail('NOT_IN_ROOM');
    const player = this.findPlayer(room, token);
    player.connected = false;
    if (room.status === 'playing') room.status = 'paused';
    room.notice = { type: 'opponent_disconnected', at: this.now() };
    return { ok: true, room };
  }

  hasConnectedPlayers(room) {
    return room.players.some((p) => p.connected);
  }

  deleteRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (const p of room.players) this.tokenToCode.delete(p.token);
    this.rooms.delete(code);
  }

  /** 給特定玩家看的狀態（不洩漏任何 token）。 */
  snapshot(room, token) {
    const me = this.findPlayer(room, token);
    const opp = this.opponentOf(room, token);
    const g = room.game;
    return {
      code: room.code,
      status: room.status,
      round: room.round,
      you: me ? { symbol: me.symbol, isHost: me.isHost, ready: me.ready } : null,
      players: room.players.map((p) => ({
        symbol: p.symbol,
        isHost: p.isHost,
        ready: p.ready,
        connected: p.connected,
        isYou: p.token === token,
      })),
      game: g && {
        board: g.board,
        pieces: g.pieces,
        turn: g.turn,
        winner: g.winner,
        winLine: g.winLine,
        history: g.history,
        nextToVanish: { O: nextToVanish(g, 'O'), X: nextToVanish(g, 'X') },
      },
      result: room.result,
      rematch: {
        you: room.rematchVotes.has(token),
        opponent: opp ? room.rematchVotes.has(opp.token) : false,
        available: room.status === 'finished' && room.players.length === 2,
      },
      notice: room.notice,
      reconnectTimeoutMs: config.RECONNECT_TIMEOUT_MS,
    };
  }
}

module.exports = { RoomManager };
