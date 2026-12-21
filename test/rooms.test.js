'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomManager } = require('../src/rooms');

function setup() {
  let n = 0;
  const m = new RoomManager({ generateToken: () => `t${++n}` });
  const host = m.createRoom();
  const guest = m.joinRoom(host.room.code);
  return { m, room: host.room, h: host.token, g: guest.token };
}

function start() {
  const ctx = setup();
  ctx.m.setReady(ctx.h, true);
  ctx.m.setReady(ctx.g, true);
  return ctx;
}

test('建立與加入房間：房主 O、訪客 X，滿員拒絕第三人', () => {
  const { m, room } = setup();
  assert.equal(room.players[0].symbol, 'O');
  assert.equal(room.players[1].symbol, 'X');
  assert.equal(m.joinRoom(room.code).error, 'ROOM_FULL');
  assert.equal(m.joinRoom('NOPE00').error, 'ROOM_NOT_FOUND');
});

test('房間代碼不分大小寫', () => {
  const m = new RoomManager({ generateCode: () => 'ABC234' });
  m.createRoom();
  assert.equal(m.joinRoom(' abc234 ').ok, true);
});

test('雙方準備後才開始', () => {
  const { m, room, h, g } = setup();
  m.setReady(h, true);
  assert.equal(room.status, 'waiting');
  m.setReady(g, true);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.turn, 'O');
});

test('只有當前回合玩家可以落子', () => {
  const { m, g, h } = start();
  assert.equal(m.move(g, 0).error, 'NOT_YOUR_TURN');
  assert.equal(m.move(h, 0).ok, true);
  assert.equal(m.move(h, 1).error, 'NOT_YOUR_TURN');
  assert.equal(m.move('stranger', 1).error, 'NOT_IN_ROOM');
});

test('連線獲勝後狀態為 finished', () => {
  const { m, room, h, g } = start();
  m.move(h, 0); m.move(g, 3); m.move(h, 1); m.move(g, 4); m.move(h, 2);
  assert.equal(room.status, 'finished');
  assert.deepEqual(room.result, { winner: 'O', reason: 'line', winLine: [0, 1, 2] });
  assert.equal(m.move(g, 5).error, 'INVALID_STATE');
});

test('斷線暫停、重連恢復', () => {
  const { m, room, h, g } = start();
  m.disconnect(g);
  assert.equal(room.status, 'paused');
  assert.equal(m.move(h, 0).error, 'GAME_PAUSED');
  const r = m.joinRoom(room.code, g);
  assert.equal(r.rejoined, true);
  assert.equal(room.status, 'playing');
  assert.equal(m.move(h, 0).ok, true);
});

test('斷線時座位保留，第三人仍無法加入', () => {
  const { m, room, g } = start();
  m.disconnect(g);
  assert.equal(m.joinRoom(room.code).error, 'ROOM_FULL');
});

test('對局中離開視為認輸', () => {
  const { m, room, h, g } = start();
  const r = m.leave(h);
  assert.equal(r.forfeit, true);
  assert.equal(room.status, 'finished');
  assert.deepEqual(room.result, { winner: 'X', reason: 'forfeit', winLine: null });
  assert.equal(room.players.length, 1);
  assert.equal(room.players[0].isHost, true);
  assert.equal(m.requestRematch(g).error, 'OPPONENT_GONE');
});

test('暫停中離開也視為認輸', () => {
  const { m, room, h, g } = start();
  m.disconnect(g);
  m.leave(h);
  assert.equal(room.result.winner, 'X');
  assert.equal(room.result.reason, 'forfeit');
});

test('等待室離開不判勝負；最後一人離開刪除房間', () => {
  const { m, room, h, g } = setup();
  const r = m.leave(g);
  assert.equal(r.forfeit, false);
  assert.equal(room.status, 'waiting');
  m.leave(h);
  assert.equal(m.getRoom(room.code), null);
});

test('對手離開後新玩家可加入，房間回到等待', () => {
  const { m, room, h } = start();
  m.leave(room.players[1].token);
  const r = m.joinRoom(room.code);
  assert.equal(r.ok, true);
  assert.equal(room.status, 'waiting');
  assert.equal(room.players.find((p) => p.token === h).symbol, 'O');
  assert.equal(room.players.find((p) => p.token === r.token).symbol, 'X');
});

test('再來一局需雙方同意，並交換 O、X', () => {
  const { m, room, h, g } = start();
  m.move(h, 0); m.move(g, 3); m.move(h, 1); m.move(g, 4); m.move(h, 2);
  m.requestRematch(h);
  assert.equal(room.status, 'finished');
  m.requestRematch(g);
  assert.equal(room.status, 'playing');
  assert.equal(room.round, 2);
  assert.equal(room.players.find((p) => p.token === h).symbol, 'X');
  assert.equal(room.players.find((p) => p.token === g).symbol, 'O');
  // 新局 O（原訪客）先手
  assert.equal(m.move(h, 0).error, 'NOT_YOUR_TURN');
  assert.equal(m.move(g, 0).ok, true);
});

test('snapshot 不洩漏 token', () => {
  const { m, room, h } = start();
  const s = JSON.stringify(m.snapshot(room, h));
  for (const p of room.players) assert.equal(s.includes(p.token), false);
});
