'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: Client } = require('socket.io-client');
const { createAppServer } = require('../src/server');

function connect(url) {
  return new Promise((resolve, reject) => {
    const c = Client(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    c.once('connect', () => resolve(c));
    c.once('connect_error', reject);
  });
}
const call = (c, ev, payload = {}) => new Promise((r) => c.emit(ev, payload, r));
const nextState = (c, pred = () => true) =>
  new Promise((r) => {
    const h = (s) => { if (pred(s)) { c.off('room:state', h); r(s); } };
    c.on('room:state', h);
  });

test('端對端：建立、加入、對戰、斷線重連、認輸', async (t) => {
  const { server, io } = createAppServer();
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  t.after(() => { io.close(); server.close(); });

  const a = await connect(url);
  const created = await call(a, 'room:create');
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z0-9]{6}$/);

  let b = await connect(url);
  const joined = await call(b, 'room:join', { code: created.code.toLowerCase() });
  assert.equal(joined.ok, true);

  const c = await connect(url);
  assert.equal((await call(c, 'room:join', { code: created.code })).error, 'ROOM_FULL');
  c.close();

  const started = nextState(a, (s) => s.status === 'playing');
  await call(a, 'room:ready', { ready: true });
  await call(b, 'room:ready', { ready: true });
  const s1 = await started;
  assert.equal(s1.you.symbol, 'O');

  assert.equal((await call(b, 'game:move', { index: 0 })).error, 'NOT_YOUR_TURN');
  assert.equal((await call(a, 'game:move', { index: 4 })).ok, true);

  // B 斷線 → A 看到暫停
  const paused = nextState(a, (s) => s.status === 'paused');
  b.close();
  await paused;

  // B 帶 token 重連 → 恢復
  b = await connect(url);
  const resumed = nextState(a, (s) => s.status === 'playing');
  const rj = await call(b, 'room:join', { code: created.code, token: joined.token });
  assert.equal(rj.rejoined, true);
  const s2 = await resumed;
  assert.equal(s2.game.board[4], 'O');

  // A 離開 → B 獲勝
  const forfeit = nextState(b, (s) => s.status === 'finished');
  await call(a, 'room:leave');
  const s3 = await forfeit;
  assert.deepEqual(s3.result, { winner: 'X', reason: 'forfeit', winLine: null });

  a.close();
  b.close();
});
