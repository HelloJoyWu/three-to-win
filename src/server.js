'use strict';

const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { RoomManager } = require('./rooms');
const config = require('./config');

function createAppServer({ manager = new RoomManager(), roomIdleTtlMs = config.ROOM_IDLE_TTL_MS } = {}) {
  const app = express();
  app.use(express.static(path.join(__dirname, '..', 'public')));
  // 規則與電腦對手給瀏覽器共用（只開放這兩個檔案，不開放整個 src/）
  app.get('/lib/game.js', (_req, res) => res.sendFile(path.join(__dirname, 'game.js')));
  app.get('/lib/ai.js', (_req, res) => res.sendFile(path.join(__dirname, 'ai.js')));
  app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: manager.rooms.size }));

  const server = http.createServer(app);
  const io = new Server(server, { maxHttpBufferSize: 10_000 });

  const tokenToSocket = new Map(); // token -> socket.id（每個玩家同時只認一條連線）
  const cleanupTimers = new Map(); // room code -> timeout

  function emitRoom(room) {
    if (!room) return;
    for (const p of room.players) {
      const sid = tokenToSocket.get(p.token);
      if (sid) io.to(sid).emit('room:state', manager.snapshot(room, p.token));
    }
  }

  function bind(socket, token) {
    const prev = tokenToSocket.get(token);
    if (prev && prev !== socket.id) {
      const old = io.sockets.sockets.get(prev);
      if (old) {
        old.data.token = null;
        old.emit('session:replaced');
      }
    }
    tokenToSocket.set(token, socket.id);
    socket.data.token = token;
  }

  function unbind(socket) {
    const token = socket.data.token;
    if (token && tokenToSocket.get(token) === socket.id) tokenToSocket.delete(token);
    socket.data.token = null;
  }

  function cancelCleanup(code) {
    clearTimeout(cleanupTimers.get(code));
    cleanupTimers.delete(code);
  }

  function scheduleCleanup(room) {
    cancelCleanup(room.code);
    const timer = setTimeout(() => {
      cleanupTimers.delete(room.code);
      const current = manager.getRoom(room.code);
      if (current && !manager.hasConnectedPlayers(current)) manager.deleteRoom(room.code);
    }, roomIdleTtlMs);
    timer.unref?.();
    cleanupTimers.set(room.code, timer);
  }

  io.on('connection', (socket) => {
    // 包裝事件：統一處理 ack 與例外
    const on = (event, handler) => {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          reply(handler(payload || {}));
        } catch (err) {
          console.error(`[${event}]`, err);
          reply({ ok: false, error: 'SERVER_ERROR' });
        }
      });
    };

    const requireToken = () => socket.data.token || null;

    on('room:create', () => {
      if (socket.data.token) return { ok: false, error: 'ALREADY_IN_ROOM' };
      const res = manager.createRoom();
      bind(socket, res.token);
      emitRoom(res.room);
      return { ok: true, code: res.room.code, token: res.token };
    });

    on('room:join', ({ code, token }) => {
      const res = manager.joinRoom(code, typeof token === 'string' ? token : undefined);
      if (!res.ok) return res;
      if (socket.data.token && socket.data.token !== res.token) unbind(socket);
      bind(socket, res.token);
      cancelCleanup(res.room.code);
      emitRoom(res.room);
      return { ok: true, code: res.room.code, token: res.token, rejoined: res.rejoined };
    });

    on('room:ready', ({ ready }) => {
      const token = requireToken();
      if (!token) return { ok: false, error: 'NOT_IN_ROOM' };
      const res = manager.setReady(token, ready);
      if (res.ok) emitRoom(res.room);
      return res.ok ? { ok: true } : res;
    });

    on('game:move', ({ index }) => {
      const token = requireToken();
      if (!token) return { ok: false, error: 'NOT_IN_ROOM' };
      const res = manager.move(token, index);
      if (res.ok) emitRoom(res.room);
      return res.ok ? { ok: true, move: res.move } : res;
    });

    on('game:rematch', () => {
      const token = requireToken();
      if (!token) return { ok: false, error: 'NOT_IN_ROOM' };
      const res = manager.requestRematch(token);
      if (res.ok) emitRoom(res.room);
      return res.ok ? { ok: true } : res;
    });

    on('room:leave', () => {
      const token = requireToken();
      if (!token) return { ok: true };
      const res = manager.leave(token);
      unbind(socket);
      if (res.ok && res.room) emitRoom(res.room);
      return { ok: true };
    });

    socket.on('disconnect', () => {
      const token = socket.data.token;
      if (!token || tokenToSocket.get(token) !== socket.id) return;
      unbind(socket);
      const res = manager.disconnect(token);
      if (!res.ok) return;
      emitRoom(res.room);
      if (!manager.hasConnectedPlayers(res.room)) scheduleCleanup(res.room);
      // TODO（待定）：單人斷線的重連期限與逾時結果。決定後在此依
      // config.RECONNECT_TIMEOUT_MS 設定計時器，逾時時判定結果並 emitRoom。
    });
  });

  return { app, server, io, manager };
}

if (require.main === module) {
  const { server } = createAppServer();
  server.listen(config.PORT, () => {
    console.log(`Three to Win 已啟動：http://localhost:${config.PORT}`);
  });
}

module.exports = { createAppServer };
