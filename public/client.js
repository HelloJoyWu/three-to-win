'use strict';

(() => {
  const CELL_NAMES = ['左上', '上', '右上', '左', '中央', '右', '左下', '下', '右下'];
  const ERRORS = {
    ROOM_NOT_FOUND: '找不到這個房間，請確認代碼。',
    ROOM_FULL: '房間已滿。',
    NOT_IN_ROOM: '你不在房間內。',
    ALREADY_IN_ROOM: '你已經在房間內。',
    INVALID_STATE: '目前無法進行這個操作。',
    GAME_PAUSED: '對局暫停中，等待對手重新連線。',
    GAME_OVER: '本局已結束。',
    NOT_YOUR_TURN: '還沒輪到你。',
    CELL_OCCUPIED: '只能下在空格。',
    INVALID_CELL: '無效的格子。',
    OPPONENT_GONE: '對手已離開，無法再來一局。',
    TIMEOUT: '伺服器沒有回應，請再試一次。',
    SERVER_ERROR: '伺服器發生錯誤。',
  };
  const STORAGE_KEY = 'ttw.session';
  const $ = (id) => document.getElementById(id);

  // 每個分頁獨立一組身分（sessionStorage），重新整理仍能回到房間
  const store = {
    load() { try { return JSON.parse(sessionStorage.getItem(STORAGE_KEY)); } catch { return null; } },
    save(v) { try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(v)); } catch {} },
    clear() { try { sessionStorage.removeItem(STORAGE_KEY); } catch {} },
  };

  // 個人偏好（localStorage，跨分頁、關掉瀏覽器後仍保留）
  const PREFS_KEY = 'ttw.prefs';
  const prefs = Object.assign(
    { showOrder: true, cpuLevel: 'normal', cpuSide: 'O' },
    (() => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } })(),
  );
  const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {} };

  const G = window.ThreeToWinGame;
  const AI = window.ThreeToWinAI;
  const LEVEL_NAMES = { easy: '簡單', normal: '普通', hard: '困難' };

  const state = {
    session: store.load(), // { code, token }
    snap: null,
    pending: false,
    lastNoticeAt: null,
    connectedOnce: false,
    cpu: null, // 跟電腦玩：{ game, me, level, round, thinking, timer }
  };

  /** 目前要顯示的狀態：電腦對戰優先，其次是線上房間。 */
  function currentSnap() {
    if (state.cpu) return cpuSnap();
    return state.session ? state.snap : null;
  }

  const socket = io({ autoConnect: true });

  function request(event, payload = {}) {
    return new Promise((resolve) => {
      socket.timeout(5000).emit(event, payload, (err, res) => {
        resolve(err ? { ok: false, error: 'TIMEOUT' } : res);
      });
    });
  }

  // ---------- toast ----------
  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
  }
  const errMsg = (code) => ERRORS[code] || `發生錯誤（${code}）`;

  // ---------- 房間操作 ----------
  function enterRoom(code, token) {
    state.session = { code, token };
    store.save(state.session);
    const url = new URL(location.href);
    url.searchParams.set('room', code);
    history.replaceState(null, '', url);
    // 伺服器會先推 room:state 再回 ack，那時 session 尚未設定而沒畫出房間，這裡補畫一次
    render();
  }

  function exitRoom(message) {
    state.session = null;
    state.snap = null;
    state.lastNoticeAt = null;
    store.clear();
    const url = new URL(location.href);
    url.searchParams.delete('room');
    history.replaceState(null, '', url);
    render();
    if (message) toast(message);
  }

  async function createRoom() {
    $('btn-create').disabled = true;
    const res = await request('room:create');
    $('btn-create').disabled = false;
    if (!res.ok) return toast(errMsg(res.error));
    enterRoom(res.code, res.token);
  }

  async function joinRoom(code) {
    const raw = String(code || '');
    // 全形英數（中文輸入法常見）轉半形，並去掉空白等符號
    code = raw.normalize('NFKC').replace(/[^0-9a-z]/gi, '').toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      return toast(/[^\x00-\x7F]/.test(raw)
        ? '代碼只有英文和數字，請切換成英文輸入法再輸入。'
        : '請輸入 6 碼房間代碼。');
    }
    const res = await request('room:join', { code });
    if (!res.ok) return toast(errMsg(res.error));
    enterRoom(res.code, res.token);
  }

  async function rejoin() {
    const { code, token } = state.session;
    const res = await request('room:join', { code, token });
    if (!res.ok) return exitRoom(errMsg(res.error));
    if (!res.rejoined) {
      // token 已失效但房間有空位，等同以新身分加入
      enterRoom(res.code, res.token);
    }
  }

  async function leaveRoom() {
    if (state.cpu) return endCpu();
    const s = state.snap;
    const inGame = s && (s.status === 'playing' || s.status === 'paused');
    if (inGame && !confirm('對局進行中離開將視為認輸，確定要離開嗎？')) return;
    await request('room:leave');
    exitRoom('已離開房間');
  }

  async function toggleReady() {
    const ready = !(state.snap && state.snap.you && state.snap.you.ready);
    const res = await request('room:ready', { ready });
    if (!res.ok) toast(errMsg(res.error));
  }

  async function play(index) {
    if (state.cpu) return cpuPlay(index);
    if (state.pending) return;
    state.pending = true;
    renderBoard();
    const res = await request('game:move', { index });
    state.pending = false;
    if (!res.ok) toast(errMsg(res.error));
    renderBoard();
  }

  async function rematch() {
    if (state.cpu) return cpuRematch();
    const res = await request('game:rematch');
    if (!res.ok) toast(errMsg(res.error));
  }

  // ---------- 跟電腦玩（在瀏覽器內進行，不經過伺服器） ----------
  function startCpu() {
    if (!G || !AI) {
      // /lib/game.js 或 /lib/ai.js 沒載入（常見原因：伺服器是改版前啟動的）
      return toast('電腦對手載入失敗，請重新啟動伺服器（npm start）後重新整理。');
    }
    const level = prefs.cpuLevel;
    const side = prefs.cpuSide;
    const me = side === 'random' ? (Math.random() < 0.5 ? 'O' : 'X') : side;
    state.cpu = { game: G.createGame(), me, level, round: 1, thinking: false, timer: null };
    render();
    toast(`對局開始，你是 ${me}${me === 'O' ? '（先手）' : '（後手）'}`);
    maybeCpuMove();
  }

  function cpuSnap() {
    const c = state.cpu;
    const g = c.game;
    const opp = G.other(c.me);
    return {
      mode: 'cpu',
      status: g.winner ? 'finished' : 'playing',
      round: c.round,
      you: { symbol: c.me, isHost: true, ready: true },
      players: [
        { symbol: c.me, isYou: true, connected: true },
        { symbol: opp, isYou: false, connected: true, isCpu: true },
      ],
      game: { ...g, nextToVanish: { O: G.nextToVanish(g, 'O'), X: G.nextToVanish(g, 'X') } },
      result: g.winner ? { winner: g.winner, reason: 'line', winLine: g.winLine } : null,
      rematch: { you: false, opponent: false, available: true },
    };
  }

  function cpuPlay(index) {
    const c = state.cpu;
    if (c.thinking || c.game.winner || c.game.turn !== c.me) return;
    const r = G.applyMove(c.game, c.me, index);
    if (!r.ok) return toast(errMsg(r.error));
    c.game = r.game;
    render();
    maybeCpuMove();
  }

  function maybeCpuMove() {
    const c = state.cpu;
    if (!c || c.game.winner || c.game.turn === c.me) return;
    c.thinking = true;
    render();
    // 稍微停頓，讓玩家看得到電腦下在哪
    c.timer = setTimeout(() => {
      if (state.cpu !== c) return;
      const index = AI.chooseMove(c.game, c.level);
      c.game = G.applyMove(c.game, c.game.turn, index).game;
      c.thinking = false;
      render();
    }, 450 + Math.random() * 350);
  }

  /** 再來一局：與線上對戰相同，交換 O、X（O 仍先手）。 */
  function cpuRematch() {
    const c = state.cpu;
    clearTimeout(c.timer);
    c.me = G.other(c.me);
    c.game = G.createGame();
    c.round += 1;
    c.thinking = false;
    render();
    toast(`第 ${c.round} 局，你是 ${c.me}${c.me === 'O' ? '（先手）' : '（後手）'}`);
    maybeCpuMove();
  }

  function endCpu() {
    if (state.cpu) clearTimeout(state.cpu.timer);
    state.cpu = null;
    render();
  }

  async function copy(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(okMsg);
  }

  const inviteLink = (code) => `${location.origin}${location.pathname}?room=${code}`;

  // ---------- socket 事件 ----------
  socket.on('connect', () => {
    $('conn-banner').hidden = true;
    if (state.session) {
      rejoin();
    } else if (!state.connectedOnce) {
      const code = new URL(location.href).searchParams.get('room');
      if (code) joinRoom(code); // 開啟邀請連結即自動加入
    }
    state.connectedOnce = true;
  });

  socket.on('disconnect', () => {
    if (state.session) $('conn-banner').hidden = false;
    state.pending = false;
  });

  socket.on('session:replaced', () => {
    exitRoom('你已在其他分頁開啟這個房間。');
  });

  socket.on('room:state', (snap) => {
    const prev = state.snap;
    state.snap = snap;
    handleNotice(prev, snap);
    render();
  });

  function handleNotice(prev, snap) {
    const n = snap.notice;
    if (!n) return;
    const first = state.lastNoticeAt === null;
    if (n.at === state.lastNoticeAt) return;
    state.lastNoticeAt = n.at;
    if (first || !prev) return; // 剛進房時不重播舊通知

    const opp = snap.players.find((p) => !p.isYou);
    switch (n.type) {
      case 'opponent_joined': if (opp) toast('對手已加入房間'); break;
      case 'opponent_left':
        toast(snap.result && snap.result.reason === 'forfeit' ? '對手離開房間，判你獲勝' : '對手已離開房間');
        break;
      case 'opponent_disconnected': if (opp && !opp.connected) toast('對手連線中斷'); break;
      case 'resumed': toast('雙方已連線，對局繼續'); break;
      case 'game_started': toast(snap.round > 1 ? `第 ${snap.round} 局開始，雙方交換符號` : '對局開始！'); break;
    }
  }

  // ---------- 畫面 ----------
  function showView(name) {
    for (const v of ['home', 'lobby', 'game']) $(`view-${v}`).hidden = v !== name;
  }

  function render() {
    document.body.classList.toggle('no-order', !prefs.showOrder);
    document.querySelectorAll('.js-pref-order').forEach((el) => { el.checked = prefs.showOrder; });
    const s = currentSnap();
    if (!s) {
      showView('home');
      const code = new URL(location.href).searchParams.get('room');
      // 只自動帶入一次，避免使用者清空後又被填回去
      if (code && !state.prefilled) {
        state.prefilled = true;
        $('input-code').value = code.toUpperCase().slice(0, 6);
      }
      return;
    }
    if (s.status === 'waiting') {
      showView('lobby');
      renderLobby(s);
    } else {
      showView('game');
      renderGame(s);
    }
  }

  function renderLobby(s) {
    $('lobby-code').textContent = s.code;
    const list = $('lobby-players');
    list.innerHTML = '';
    for (const sym of ['O', 'X']) {
      const p = s.players.find((pl) => pl.symbol === sym);
      const li = document.createElement('li');
      if (!p) {
        li.innerHTML = `<span class="sym sym-${sym}">${sym}</span><span class="name empty">等待對手加入…</span>`;
      } else {
        const role = p.isHost ? '房主' : '訪客';
        li.innerHTML = `
          <span class="sym sym-${sym}">${sym}</span>
          <span class="name">${role}${p.isYou ? '（你）' : ''}</span>
          <span class="tag ${p.connected ? 'ok' : 'bad'}">${p.connected ? '已連線' : '斷線'}</span>
          <span class="tag ${p.ready ? 'ok' : ''}">${p.ready ? '已準備' : '未準備'}</span>`;
      }
      list.appendChild(li);
    }
    const full = s.players.length === 2;
    const ready = s.you && s.you.ready;
    $('btn-ready').textContent = ready ? '取消準備' : '準備';
    $('btn-ready').classList.toggle('primary', !ready);
    $('lobby-hint').textContent = !full
      ? '把房間代碼或邀請連結傳給朋友。'
      : ready ? '等待對手準備…' : '雙方都準備後開始，O 先手。';
  }

  function renderGame(s) {
    const g = s.game;
    const me = s.you.symbol;
    const opp = s.players.find((p) => !p.isYou);
    const oppSym = me === 'O' ? 'X' : 'O';

    $('game-you').innerHTML = `你是 <b class="sym-${me}">${me}</b>`;
    const oppName = s.mode === 'cpu' ? `電腦（${LEVEL_NAMES[state.cpu.level]}）` : '對手';
    $('game-opp').innerHTML = opp
      ? `${oppName} <b class="sym-${oppSym}">${oppSym}</b>${opp.connected ? '' : ' · 斷線'}`
      : '對手已離開';
    document.querySelectorAll('#view-game .js-leave').forEach((b) => {
      b.textContent = s.mode === 'cpu' ? '結束對局' : '離開房間';
    });

    const turnEl = $('game-turn');
    turnEl.classList.toggle('mine', s.status === 'playing' && g.turn === me);
    if (s.status === 'finished') turnEl.textContent = '對局結束';
    else if (s.status === 'paused') turnEl.textContent = '暫停中';
    else if (g.turn === me) turnEl.textContent = '輪到你';
    else turnEl.textContent = s.mode === 'cpu' ? '電腦思考中…' : '輪到對手';

    $('game-paused').hidden = s.status !== 'paused';

    // 下一個將消失的棋子提示
    let hint = '';
    if (prefs.showOrder && s.status === 'playing' && g.turn) {
      const v = g.nextToVanish[g.turn];
      if (v !== null) {
        hint = g.turn === me
          ? `你這手落子後，你在「${CELL_NAMES[v]}」的 ${me} 會消失`
          : `${s.mode === 'cpu' ? '電腦' : '對手'}這手落子後，在「${CELL_NAMES[v]}」的 ${oppSym} 會消失`;
      }
    }
    $('game-hint').textContent = hint || '\u00a0';

    renderBoard();
    renderResult(s);
    renderLog(g);
    $('btn-leave-game').hidden = s.status === 'finished';
  }

  function renderBoard() {
    const s = currentSnap();
    if (!s || !s.game) return;
    const g = s.game;
    const me = s.you.symbol;
    const busy = state.cpu ? state.cpu.thinking : state.pending;
    const myTurn = s.status === 'playing' && g.turn === me && !busy;
    const last = g.history[g.history.length - 1];
    const win = new Set(g.winLine || []);
    const showOrder = prefs.showOrder && s.status === 'playing' && g.turn;
    const vanishNext = showOrder ? g.nextToVanish[g.turn] : null;
    const vanishLater = showOrder ? g.nextToVanish[G.other(g.turn)] : null;

    const board = $('board');
    if (board.children.length !== 9) {
      board.innerHTML = '';
      for (let i = 0; i < 9; i++) {
        const b = document.createElement('button');
        b.className = 'cell';
        b.dataset.index = i;
        b.addEventListener('click', () => play(i));
        board.appendChild(b);
      }
    }

    g.board.forEach((v, i) => {
      const cell = board.children[i];
      const playable = myTurn && v === null;
      cell.className = 'cell';
      if (v) cell.classList.add(v);
      if (playable) cell.classList.add('playable');
      if (win.has(i)) cell.classList.add('win');
      if (i === vanishNext) cell.classList.add('vanish-next');
      if (i === vanishLater) cell.classList.add('vanish-later');
      if (last && last.index === i && !g.winner) cell.classList.add('last');
      cell.disabled = !playable;

      // 顯示該子在自己三子中的先後（1 = 最早）
      const order = v ? g.pieces[v].indexOf(i) + 1 : 0;
      cell.innerHTML = v ? (prefs.showOrder ? `${v}<span class="age">${order}</span>` : v) : '';
      const orderText = prefs.showOrder ? `（第 ${order} 早）` : '';
      cell.setAttribute('aria-label', `${CELL_NAMES[i]}${v ? `：${v}${orderText}` : '：空格'}`);
    });
  }

  function renderResult(s) {
    const box = $('result');
    if (s.status !== 'finished' || !s.result) { box.hidden = true; return; }
    box.hidden = false;
    const me = s.you.symbol;
    const won = s.result.winner === me;
    $('result-title').textContent = won ? '🎉 你贏了！' : (s.mode === 'cpu' ? '電腦獲勝' : '對手獲勝');
    $('result-title').className = `result-title sym-${s.result.winner}`;

    let sub = `${s.result.winner} 連成一線`;
    if (s.result.reason === 'forfeit') sub = won ? '對手離開房間，視為認輸' : '你離開了對局';

    const btn = $('btn-rematch');
    if (!s.rematch.available) {
      btn.disabled = true;
      btn.textContent = '再來一局';
      sub += '。可把代碼傳給新朋友，等他加入。';
    } else if (s.rematch.you) {
      btn.disabled = true;
      btn.textContent = '等待對手同意…';
    } else {
      btn.disabled = false;
      btn.textContent = s.rematch.opponent ? '對手想再來一局，同意！' : '再來一局';
    }
    $('result-sub').textContent = sub;
  }

  function renderLog(g) {
    const ol = $('move-log');
    ol.innerHTML = '';
    for (const m of g.history) {
      const li = document.createElement('li');
      li.textContent = `${m.symbol} 下在${CELL_NAMES[m.index]}` +
        (m.removed !== null ? `，移除${CELL_NAMES[m.removed]}` : '');
      ol.appendChild(li);
    }
    $('log-count').textContent = g.history.length ? `（${g.history.length} 手）` : '';
    ol.scrollTop = ol.scrollHeight;
  }

  // ---------- 綁定 ----------
  $('btn-create').addEventListener('click', createRoom);
  $('form-join').addEventListener('submit', (e) => { e.preventDefault(); joinRoom($('input-code').value); });
  // 不在輸入過程中改寫內容：使用中文輸入法組字時改寫會打斷組字，導致無法輸入。
  // 大寫由 CSS text-transform 顯示，送出時才在 joinRoom() 正規化。
  // 點進輸入框時全選，讓自動帶入的代碼可以直接被覆蓋。
  $('input-code').addEventListener('focus', (e) => e.target.select());
  $('btn-ready').addEventListener('click', toggleReady);
  $('btn-rematch').addEventListener('click', rematch);
  $('btn-copy-link').addEventListener('click', () => copy(inviteLink(state.snap.code), '已複製邀請連結'));
  $('btn-copy-code').addEventListener('click', () => copy(state.snap.code, '已複製房間代碼'));
  document.querySelectorAll('.js-leave').forEach((b) => b.addEventListener('click', leaveRoom));

  // 跟電腦玩：還原上次的選擇
  document.querySelectorAll('input[name="cpu-level"]').forEach((el) => {
    el.checked = el.value === prefs.cpuLevel;
    el.addEventListener('change', () => { prefs.cpuLevel = el.value; savePrefs(); });
  });
  document.querySelectorAll('input[name="cpu-side"]').forEach((el) => {
    el.checked = el.value === prefs.cpuSide;
    el.addEventListener('change', () => { prefs.cpuSide = el.value; savePrefs(); });
  });
  $('btn-cpu').addEventListener('click', startCpu);

  // 消失順序提示（首頁與對戰頁兩個開關同步）
  document.querySelectorAll('.js-pref-order').forEach((el) => {
    el.addEventListener('change', () => { prefs.showOrder = el.checked; savePrefs(); render(); });
  });

  render();
})();
