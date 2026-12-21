'use strict';

module.exports = {
  PORT: Number(process.env.PORT) || 3000,

  // 待定：單一玩家斷線後的重連期限與逾時結果尚未決定。
  // null = 不設期限，對局維持暫停直到對方重連或離開。
  // 決定後可改成毫秒數（例如 60_000），並在 server.js 的 TODO 處實作逾時結果。
  RECONNECT_TIMEOUT_MS: null,

  // 雙方都斷線後，房間保留多久才清除（避免記憶體累積）。
  ROOM_IDLE_TTL_MS: Number(process.env.ROOM_IDLE_TTL_MS) || 30 * 60 * 1000,

  ROOM_CODE_LENGTH: 6,
  // 排除易混淆字元 0/O、1/I/L
  ROOM_CODE_ALPHABET: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
};
