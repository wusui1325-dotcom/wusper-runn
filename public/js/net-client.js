/**
 * Wusper Runn - Real-time WebSocket Matchmaking & 1v1 PvP Room Client
 */

export class RunnNetClient {
  constructor(callbacks = {}) {
    this.cb = callbacks;
    this.lobbyWs = null;
    this.roomWs = null;
    this.pingTimer = null;
    this.roomPingTimer = null;
    this.playerName = '';
    this.roomCode = null;
    this.slot = 0;
  }

  _wsBase() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}`;
  }

  connectLobby(name) {
    this.playerName = name || '軟糖旅人';
    if (this.lobbyWs && (this.lobbyWs.readyState === 0 || this.lobbyWs.readyState === 1)) {
      this._sendLobby({ type: 'set_name', name: this.playerName });
      return;
    }

    const url = `${this._wsBase()}/ws/match?name=${encodeURIComponent(this.playerName)}`;
    const ws = new WebSocket(url);
    this.lobbyWs = ws;

    ws.addEventListener('open', () => {
      this.cb.onLobbyConnected?.();
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        this._sendLobby({ type: 'ping' });
      }, 15000);
    });

    ws.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'lobby_welcome' || msg.type === 'lobby_stats' || msg.type === 'pong') {
          this.cb.onLobbyStats?.({ online: msg.online || 1, queuing: msg.queuing || 0 });
        } else if (msg.type === 'queue_status') {
          this.cb.onQueueStatus?.(msg);
        } else if (msg.type === 'match_found') {
          this.cb.onMatchFound?.(msg);
        } else if (msg.type === 'room_created') {
          this.cb.onRoomCreated?.(msg.roomCode);
        }
      } catch (_) {}
    });

    ws.addEventListener('close', () => {
      clearInterval(this.pingTimer);
      this.lobbyWs = null;
      // Gentle reconnect after 3s
      setTimeout(() => {
        if (!this.roomWs) this.connectLobby(this.playerName);
      }, 3000);
    });
  }

  joinQueue(name) {
    this.playerName = name || this.playerName;
    if (!this.lobbyWs || this.lobbyWs.readyState !== 1) {
      this.connectLobby(this.playerName);
      setTimeout(() => this._sendLobby({ type: 'queue_join', name: this.playerName }), 500);
    } else {
      this._sendLobby({ type: 'queue_join', name: this.playerName });
    }
  }

  leaveQueue() {
    this._sendLobby({ type: 'queue_leave' });
  }

  createPrivateRoom(name) {
    this.playerName = name || this.playerName;
    if (!this.lobbyWs || this.lobbyWs.readyState !== 1) {
      this.connectLobby(this.playerName);
      setTimeout(() => this._sendLobby({ type: 'create_room' }), 500);
    } else {
      this._sendLobby({ type: 'create_room' });
    }
  }

  joinRoom(code, name) {
    this.leaveRoom();
    this.playerName = name || this.playerName;
    this.roomCode = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

    const url = `${this._wsBase()}/ws/room/${encodeURIComponent(this.roomCode)}?name=${encodeURIComponent(this.playerName)}`;
    const ws = new WebSocket(url);
    this.roomWs = ws;

    ws.addEventListener('open', () => {
      clearInterval(this.roomPingTimer);
      this.roomPingTimer = setInterval(() => {
        this._sendRoom({ type: 'ping' });
      }, 12000);
    });

    ws.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'room_joined') {
          this.slot = msg.slot;
          this.cb.onRoomJoined?.(msg);
        } else if (msg.type === 'room_state') {
          this.cb.onRoomState?.(msg);
        } else if (msg.type === 'match_countdown') {
          this.cb.onMatchCountdown?.(msg);
        } else if (msg.type === 'match_start') {
          this.cb.onMatchStart?.(msg);
        } else if (msg.type === 'opponent_sync') {
          this.cb.onOpponentSync?.(msg);
        } else if (msg.type === 'incoming_attack') {
          this.cb.onIncomingAttack?.(msg);
        } else if (msg.type === 'tug_update') {
          this.cb.onTugUpdate?.(msg);
        } else if (msg.type === 'overdrive_start') {
          this.cb.onOverdriveStart?.(msg);
        } else if (msg.type === 'sudden_death_start') {
          this.cb.onSuddenDeathStart?.(msg);
        } else if (msg.type === 'match_end') {
          this.cb.onMatchEnd?.(msg);
        } else if (msg.type === 'opponent_rematch') {
          this.cb.onOpponentRematch?.();
        }
      } catch (_) {}
    });

    ws.addEventListener('close', (evt) => {
      clearInterval(this.roomPingTimer);
      if (this.roomWs === ws) {
        this.roomWs = null;
        this.cb.onRoomClosed?.(evt);
      }
    });

    ws.addEventListener('error', () => {
      this.cb.onRoomError?.('無法連線至房間，請確認房號是否正確或房間已滿。');
    });
  }

  sendState(state) {
    this._sendRoom({ type: 'state_sync', ...state });
  }

  sendAttack(power, label, isCounter = false) {
    this._sendRoom({ type: 'send_attack', power, label, isCounter });
  }

  sendMomentum(amount, combo = 1, isCounter = false) {
    this._sendRoom({ type: 'push_momentum', amount, combo, isCounter });
  }

  requestRematch() {
    this._sendRoom({ type: 'request_rematch' });
  }

  leaveRoom() {
    clearInterval(this.roomPingTimer);
    if (this.roomWs) {
      const ws = this.roomWs;
      this.roomWs = null;
      try { ws.close(); } catch (_) {}
    }
    this.roomCode = null;
  }

  _sendLobby(obj) {
    if (this.lobbyWs && this.lobbyWs.readyState === 1) {
      this.lobbyWs.send(JSON.stringify(obj));
    }
  }

  _sendRoom(obj) {
    if (this.roomWs && this.roomWs.readyState === 1) {
      this.roomWs.send(JSON.stringify(obj));
    }
  }
}
