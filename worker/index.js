/**
 * Wusper Runn - Cloudflare Worker + Durable Objects
 * Real-time Matchmaking (RunnMatchmaker) & 1v1 PvP Battle Rooms (RunnRoom)
 * Serves static assets with smart cache headers (no-cache for HTML/JS/CSS, long cache for images).
 */

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomRoomCode(len = 4) {
  let out = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += ROOM_CHARS[bytes[i] % ROOM_CHARS.length];
  }
  return out;
}

function sanitizeName(name) {
  const clean = String(name || '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 14);
  return clean || ('軟糖旅人' + Math.floor(100 + Math.random() * 900));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return Response.json({
        ok: true,
        service: 'wusper-runn',
        version: '20261230-8',
        ts: Date.now()
      }, { headers: { 'Cache-Control': 'no-store' } });
    }

    if (url.pathname === '/api/stats') {
      const mmId = env.MATCHMAKER.idFromName('global-matchmaker-v1');
      const mm = env.MATCHMAKER.get(mmId);
      return mm.fetch(new Request('https://internal/stats'));
    }

    if (url.pathname === '/ws/match') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const mmId = env.MATCHMAKER.idFromName('global-matchmaker-v1');
      const mm = env.MATCHMAKER.get(mmId);
      return mm.fetch(request);
    }

    if (url.pathname.startsWith('/ws/room/')) {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const code = url.pathname.slice('/ws/room/'.length).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!code || code.length < 3) {
        return new Response('Invalid room code', { status: 400 });
      }
      const roomId = env.ROOM.idFromName('room-' + code);
      const room = env.ROOM.get(roomId);
      return room.fetch(request);
    }

    if (env.ASSETS) {
      const resp = await env.ASSETS.fetch(request);
      const headers = new Headers(resp.headers);
      const p = url.pathname;
      if (p === '/' || p.endsWith('.html') || p.endsWith('.js') || p.endsWith('.css')) {
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (p.startsWith('/assets/')) {
        headers.set('Cache-Control', 'public, max-age=604800');
      }
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers
      });
    }
    return new Response('Not Found', { status: 404 });
  }
};

export class RunnMatchmaker {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Map();
    this.queue = [];
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/stats') {
      this.cleanupClosed();
      return Response.json({
        online: this.sockets.size,
        queuing: this.queue.length
      }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const id = crypto.randomUUID();
    const name = sanitizeName(url.searchParams.get('name'));
    this.sockets.set(id, { ws: server, name, queuing: false, joinedAt: Date.now() });

    server.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        this.handleMessage(id, msg);
      } catch (_) {}
    });

    const onLeave = () => {
      this.removeFromQueue(id);
      this.sockets.delete(id);
      this.broadcastStats();
    };

    server.addEventListener('close', onLeave);
    server.addEventListener('error', onLeave);

    this.send(server, {
      type: 'lobby_welcome',
      online: this.sockets.size,
      queuing: this.queue.length
    });
    this.broadcastStats();

    return new Response(null, { status: 101, webSocket: client });
  }

  handleMessage(id, msg) {
    const client = this.sockets.get(id);
    if (!client) return;

    if (msg.type === 'ping') {
      this.send(client.ws, { type: 'pong', online: this.sockets.size, queuing: this.queue.length });
      return;
    }
    if (msg.type === 'set_name') {
      client.name = sanitizeName(msg.name);
      return;
    }
    if (msg.type === 'queue_join') {
      client.name = sanitizeName(msg.name || client.name);
      if (!client.queuing) {
        client.queuing = true;
        this.queue.push(id);
      }
      this.send(client.ws, {
        type: 'queue_status',
        queuing: true,
        position: this.queue.indexOf(id) + 1,
        online: this.sockets.size
      });
      this.tryPair();
      this.broadcastStats();
      return;
    }
    if (msg.type === 'queue_leave') {
      this.removeFromQueue(id);
      this.send(client.ws, { type: 'queue_status', queuing: false, online: this.sockets.size });
      this.broadcastStats();
      return;
    }
    if (msg.type === 'create_room') {
      this.removeFromQueue(id);
      const roomCode = randomRoomCode(4);
      this.send(client.ws, { type: 'room_created', roomCode });
      return;
    }
  }

  tryPair() {
    this.cleanupClosed();
    while (this.queue.length >= 2) {
      const idA = this.queue.shift();
      const idB = this.queue.shift();
      const a = this.sockets.get(idA);
      const b = this.sockets.get(idB);
      if (!a || !b) {
        if (a) this.queue.unshift(idA);
        if (b) this.queue.unshift(idB);
        break;
      }
      a.queuing = false;
      b.queuing = false;
      const roomCode = randomRoomCode(5);
      this.send(a.ws, { type: 'match_found', roomCode, opponent: b.name });
      this.send(b.ws, { type: 'match_found', roomCode, opponent: a.name });
    }
  }

  removeFromQueue(id) {
    const client = this.sockets.get(id);
    if (client) client.queuing = false;
    this.queue = this.queue.filter((x) => x !== id);
  }

  cleanupClosed() {
    for (const [id, c] of this.sockets.entries()) {
      if (c.ws.readyState !== 1) this.sockets.delete(id);
    }
    this.queue = this.queue.filter((id) => this.sockets.has(id));
  }

  broadcastStats() {
    this.cleanupClosed();
    const payload = JSON.stringify({
      type: 'lobby_stats',
      online: this.sockets.size,
      queuing: this.queue.length
    });
    for (const c of this.sockets.values()) {
      try { c.ws.send(payload); } catch (_) {}
    }
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }
}

const CROWN_TARGET_SCORE = 120000;
const OVERDRIVE_REMAINING_MS = 20000;
const SUDDEN_DEATH_MS = 15000;

export class RunnRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.players = new Map();
    this.phase = 'waiting';
    this.matchSeed = 0;
    this.startAt = 0;
    this.durationMs = 90000;
    this.tug = 50; // 0..100 (100 = slot 0 KO win, 0 = slot 1 KO win)
    this.overdrive = false;
    this.suddenDeath = false;
    this.endTimer = null;
    this.overdriveTimer = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const name = sanitizeName(url.searchParams.get('name'));

    this.pruneClosed();
    if (this.players.size >= 2) {
      return new Response('Room is full', { status: 409 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const slot = this.players.has(0) ? 1 : 0;
    const player = {
      id: crypto.randomUUID(),
      slot,
      ws: server,
      name,
      score: 0,
      maxCombo: 0,
      jamCount: 0,
      board: [],
      rematch: false
    };
    this.players.set(slot, player);

    server.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        this.handleMessage(slot, msg);
      } catch (_) {}
    });

    const onDisconnect = () => {
      if (!this.players.has(slot)) return;
      this.players.delete(slot);
      if (this.phase === 'playing' || this.phase === 'countdown') {
        const other = this.getOpponent(slot);
        if (other) this.finishMatch(other.slot, 'opponent_left');
        else this.resetRoom();
      } else {
        this.broadcastRoomState();
      }
    };

    server.addEventListener('close', onDisconnect);
    server.addEventListener('error', onDisconnect);

    this.send(server, { type: 'room_joined', slot, name: player.name, phase: this.phase });
    this.broadcastRoomState();

    if (this.players.size === 2 && this.phase === 'waiting') {
      this.startCountdown();
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  handleMessage(slot, msg) {
    const me = this.players.get(slot);
    if (!me) return;

    if (msg.type === 'ping') {
      this.send(me.ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'state_sync' && this.phase === 'playing') {
      me.score = Math.max(0, Math.min(9999999, Number(msg.score) || 0));
      me.maxCombo = Math.max(me.maxCombo, Math.min(99, Number(msg.combo) || 0));
      me.jamCount = Math.max(0, Math.min(64, Number(msg.jamCount) || 0));
      if (Array.isArray(msg.board) && msg.board.length <= 64) {
        me.board = msg.board;
      }

      const opp = this.getOpponent(slot);
      if (opp) {
        this.send(opp.ws, {
          type: 'opponent_sync',
          score: me.score,
          combo: Number(msg.combo) || 0,
          jamCount: me.jamCount,
          board: me.board
        });
      }

      // Victory Path 2: Crown Target Score (120,000+) while holding >= 50% tug momentum
      const myTug = slot === 0 ? this.tug : (100 - this.tug);
      if (me.score >= CROWN_TARGET_SCORE && myTug >= 50) {
        this.finishMatch(slot, 'crown_target');
      }
      return;
    }

    if (msg.type === 'push_momentum' && this.phase === 'playing') {
      const rawAmt = Math.max(0.5, Math.min(18, Number(msg.amount) || 2));
      const combo = Math.max(1, Math.min(99, Number(msg.combo) || 1));
      const isCounter = !!msg.isCounter;
      const mult = this.suddenDeath ? 1.8 : (this.overdrive ? 1.6 : 1.0);
      const delta = rawAmt * mult;

      this.tug = Math.max(0, Math.min(100, this.tug + (slot === 0 ? delta : -delta)));
      this.broadcast({
        type: 'tug_update',
        tug: Math.round(this.tug * 10) / 10,
        overdrive: this.overdrive,
        suddenDeath: this.suddenDeath,
        lastPushSlot: slot,
        isCounter
      });

      // Victory Path 1: 100% Full Domination KO
      if (this.tug >= 100) {
        this.finishMatch(0, 'ko_domination');
        return;
      }
      if (this.tug <= 0) {
        this.finishMatch(1, 'ko_domination');
        return;
      }

      // Sudden Death instant kill: first to combo 3+ or reach 65% tug wins immediately!
      if (this.suddenDeath) {
        const myTug = slot === 0 ? this.tug : (100 - this.tug);
        if (combo >= 3 || myTug >= 65) {
          this.finishMatch(slot, 'sudden_death_ko');
        }
      }
      return;
    }

    if (msg.type === 'send_attack' && this.phase === 'playing') {
      const power = Math.max(1, Math.min(6, Number(msg.power) || 1));
      const label = String(msg.label || 'COMBO').slice(0, 24);
      const isCounter = !!msg.isCounter;
      const opp = this.getOpponent(slot);
      if (opp) {
        this.send(opp.ws, { type: 'incoming_attack', power, label, from: me.name, isCounter });
      }
      return;
    }

    if (msg.type === 'request_rematch' && this.phase === 'finished') {
      me.rematch = true;
      const opp = this.getOpponent(slot);
      if (opp) {
        this.send(opp.ws, { type: 'opponent_rematch' });
        if (opp.rematch) this.startCountdown();
      }
      return;
    }
  }

  startCountdown() {
    this.clearTimers();
    this.phase = 'countdown';
    this.tug = 50;
    this.overdrive = false;
    this.suddenDeath = false;
    this.matchSeed = Math.floor(Math.random() * 2147483647);
    for (const p of this.players.values()) {
      p.score = 0; p.maxCombo = 0; p.jamCount = 0; p.board = []; p.rematch = false;
    }

    const roster = [this.players.get(0), this.players.get(1)]
      .filter(Boolean)
      .map((p) => ({ slot: p.slot, name: p.name }));

    this.broadcast({
      type: 'match_countdown',
      seed: this.matchSeed,
      durationMs: this.durationMs,
      crownTarget: CROWN_TARGET_SCORE,
      players: roster
    });

    setTimeout(() => {
      if (this.players.size < 2 || this.phase !== 'countdown') return;
      this.phase = 'playing';
      this.startAt = Date.now();
      this.broadcast({
        type: 'match_start',
        seed: this.matchSeed,
        startAt: this.startAt,
        durationMs: this.durationMs,
        crownTarget: CROWN_TARGET_SCORE
      });
      this.broadcast({
        type: 'tug_update',
        tug: 50,
        overdrive: false,
        suddenDeath: false
      });

      this.overdriveTimer = setTimeout(() => {
        if (this.phase !== 'playing') return;
        this.overdrive = true;
        this.broadcast({ type: 'overdrive_start' });
        this.broadcast({ type: 'tug_update', tug: Math.round(this.tug * 10) / 10, overdrive: true, suddenDeath: false });
      }, Math.max(5000, this.durationMs - OVERDRIVE_REMAINING_MS));

      this.endTimer = setTimeout(() => {
        if (this.phase === 'playing') this.onRegulationTimeUp();
      }, this.durationMs + 400);
    }, 3000);
  }

  onRegulationTimeUp() {
    // If tug is deadlocked within 48..52%, launch 15s Sudden Death!
    if (!this.suddenDeath && Math.abs(this.tug - 50) <= 2) {
      this.suddenDeath = true;
      this.overdrive = true;
      this.broadcast({ type: 'sudden_death_start', durationMs: SUDDEN_DEATH_MS });
      this.broadcast({ type: 'tug_update', tug: Math.round(this.tug * 10) / 10, overdrive: true, suddenDeath: true });
      this.endTimer = setTimeout(() => {
        if (this.phase === 'playing') this.finishByDomination();
      }, SUDDEN_DEATH_MS + 400);
      return;
    }
    this.finishByDomination();
  }

  finishByDomination() {
    const p0 = this.players.get(0);
    const p1 = this.players.get(1);
    if (!p0 && !p1) return this.resetRoom();
    if (p0 && !p1) return this.finishMatch(0, 'opponent_left');
    if (p1 && !p0) return this.finishMatch(1, 'opponent_left');

    let winnerSlot = -1;
    if (this.tug > 50.2) winnerSlot = 0;
    else if (this.tug < 49.8) winnerSlot = 1;
    else if (p0.score > p1.score) winnerSlot = 0;
    else if (p1.score > p0.score) winnerSlot = 1;
    this.finishMatch(winnerSlot, 'time_up_domination');
  }

  finishMatch(winnerSlot, reason) {
    if (this.phase === 'finished') return;
    this.phase = 'finished';
    this.clearTimers();
    const summary = Array.from(this.players.values()).map((p) => ({
      slot: p.slot,
      name: p.name,
      score: p.score,
      maxCombo: p.maxCombo,
      tug: Math.round((p.slot === 0 ? this.tug : 100 - this.tug))
    }));
    this.broadcast({ type: 'match_end', winnerSlot, reason, tug: Math.round(this.tug), summary });
  }

  clearTimers() {
    if (this.endTimer) { clearTimeout(this.endTimer); this.endTimer = null; }
    if (this.overdriveTimer) { clearTimeout(this.overdriveTimer); this.overdriveTimer = null; }
  }

  resetRoom() {
    this.phase = 'waiting';
    this.tug = 50;
    this.overdrive = false;
    this.suddenDeath = false;
    this.clearTimers();
  }

  getOpponent(slot) { return this.players.get(slot === 0 ? 1 : 0) || null; }

  pruneClosed() {
    for (const [slot, p] of this.players.entries()) {
      if (p.ws.readyState !== 1) this.players.delete(slot);
    }
  }

  broadcastRoomState() {
    const players = Array.from(this.players.values()).map((p) => ({
      slot: p.slot, name: p.name, score: p.score
    }));
    this.broadcast({ type: 'room_state', phase: this.phase, players });
  }

  broadcast(obj) {
    const raw = JSON.stringify(obj);
    for (const p of this.players.values()) {
      try { p.ws.send(raw); } catch (_) {}
    }
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }
}
