/**
 * Wusper Runn - Main Application Controller (v20261229-3)
 * Progressive multi-step navigation (Home -> Solo / PvP -> Waiting -> Game),
 * First-move gentle guide, ResizeObserver, Mobile PvP Strip Sync, and 60fps loop.
 */

import { RunnAudioEngine } from './audio-engine.js?v=20261230-8';
import { Match3Engine, TILE_META, renderMiniBoard } from './game-core.js?v=20261230-8';
import { RunnNetClient } from './net-client.js?v=20261230-8';
import { AchievementManager } from './achievements.js?v=20261230-8';

const $ = (id) => document.getElementById(id);

const audio = new RunnAudioEngine();
const achievements = new AchievementManager();

const assets = {
  tiles: TILE_META.map((m) => {
    const im = new Image();
    im.src = `/assets/tile-${m.key}.png`;
    return im;
  }),
  rainbow: Object.assign(new Image(), { src: '/assets/tile-rainbow.png' }),
  bomb: Object.assign(new Image(), { src: '/assets/tile-bomb.png' }),
  honeyJam: Object.assign(new Image(), { src: '/assets/fx-honey-jam.png' })
};

const BEST_KEY = 'wusper_runn_best_score';
const NAME_KEY = 'wusper_runn_nickname';
const SEEN_TIP_KEY = 'wusper_runn_seen_tip';

let bestScore = Number(localStorage.getItem(BEST_KEY) || 0);
let nickname = localStorage.getItem(NAME_KEY) || ('軟糖旅人' + Math.floor(100 + Math.random() * 900));

$('best-score-label').textContent = bestScore.toLocaleString();
$('input-nickname').value = nickname;

let currentMode = 'solo_timed';
let gameTimerEnd = 0;
let gameTimerInterval = null;
let aiInterval = null;
let aiState = null;
let mySlot = 0;
let oppScore = 0;
let oppHp = 100;
let oppName = '對手';
let toastTimer = null;
let ribbonTimer = null;
let targetScore = 0;
let displayedScore = 0;
let lastMilestoneScore = 0;
const achToastQueue = [];
let achToastBusy = false;

const CROWN_TARGET_SCORE = 120000;
const PARRY_WINDOW_MS = 2200;
let myTug = 50; // 0..100 from MY perspective
let pvpOverdrive = false;
let pvpSuddenDeath = false;
let pendingIncoming = null; // { power, label, from, expiresAt, totalMs }
let aiOverdriveTimer = null;

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function showRewardRibbon(msg) {
  const el = $('reward-ribbon');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
  clearTimeout(ribbonTimer);
  ribbonTimer = setTimeout(() => el.classList.add('hidden'), 1850);
}

function popHudElement(id) {
  const el = $(id);
  if (!el) return;
  el.classList.remove('hud-pop');
  void el.offsetWidth;
  el.classList.add('hud-pop');
}

function updateAchievementBadgeCount() {
  const lbl = $('ach-count-label');
  if (lbl) lbl.textContent = `${achievements.getUnlockedCount()}/${achievements.getTotalCount()}`;
}

function renderAchievementsModal() {
  const list = achievements.getListWithStatus();
  const unlockedCount = achievements.getUnlockedCount();
  const total = achievements.getTotalCount();
  $('ach-modal-progress').textContent = `${unlockedCount} / ${total}`;
  $('ach-modal-fill').style.width = `${Math.round((unlockedCount / Math.max(1, total)) * 100)}%`;

  const grid = $('ach-grid');
  grid.innerHTML = '';
  for (const a of list) {
    const item = document.createElement('div');
    item.className = `ach-item${a.unlocked ? ' unlocked' : ''}`;
    item.innerHTML = `
      <img src="${a.icon}" alt="" class="ach-item-icon" />
      <div class="ach-item-info">
        <div class="ach-item-top">
          <strong>${a.title}</strong>
          <span class="ach-bonus-tag">+${a.bonus.toLocaleString()}</span>
        </div>
        <span class="ach-item-desc">${a.desc}</span>
        <span class="ach-item-prog">${a.unlocked ? '已解鎖' : `進度 ${a.cur.toLocaleString()} / ${a.max.toLocaleString()}`}</span>
      </div>
    `;
    grid.appendChild(item);
  }
}

function pumpAchievementToast() {
  if (achToastBusy || achToastQueue.length === 0) return;
  achToastBusy = true;
  const ach = achToastQueue.shift();
  const el = $('achievement-toast');
  $('ach-toast-icon').src = ach.icon || '/assets/ui-trophy.png';
  $('ach-toast-title').textContent = ach.title;
  $('ach-toast-desc').textContent = ach.desc;
  $('ach-toast-bonus').textContent = `+${ach.bonus.toLocaleString()}`;

  el.classList.remove('hidden');
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';

  audio.playAchievement();
  if (typeof navigator !== 'undefined' && navigator.vibrate) {
    try { navigator.vibrate([22, 26, 40]); } catch {}
  }

  setTimeout(() => {
    el.classList.add('hidden');
    achToastBusy = false;
    setTimeout(pumpAchievementToast, 180);
  }, 2900);
}

function handleUnlockedAchievements(newlyUnlocked) {
  if (!newlyUnlocked || newlyUnlocked.length === 0) return;
  updateAchievementBadgeCount();
  for (const ach of newlyUnlocked) {
    achToastQueue.push(ach);
    if (engine.running && ach.bonus > 0) {
      engine.awardBonusPoints(ach.bonus, `成就：${ach.title}`);
    }
  }
  pumpAchievementToast();
}

updateAchievementBadgeCount();

function updateTugUI() {
  const clamped = Math.max(0, Math.min(100, Math.round(myTug)));
  const oppPct = 100 - clamped;
  const wrap = $('pvp-tug-wrap');
  if (!wrap) return;
  $('tug-my-pct').textContent = `${clamped}%`;
  $('tug-opp-pct').textContent = `${oppPct}%`;
  $('tug-my-fill').style.width = `${clamped}%`;
  $('tug-crown-pin').style.left = `${clamped}%`;

  wrap.classList.toggle('overdrive', pvpOverdrive && !pvpSuddenDeath);
  wrap.classList.toggle('sudden-death', pvpSuddenDeath);

  const badge = $('tug-phase-badge');
  if (pvpSuddenDeath) {
    badge.textContent = '驟死延長賽！3 連擊或 65% 直接絕殺';
  } else if (pvpOverdrive) {
    badge.textContent = '最終 20 秒！推力 x1.6 逆轉時刻';
  } else {
    badge.textContent = '推滿 100% KO 或先達 120,000 分';
  }
}

function clearPendingIncoming() {
  pendingIncoming = null;
  $('parry-alert-bar')?.classList.add('hidden');
}

function queueIncomingAttack(power, label, from, isCounter = false) {
  const now = performance.now();
  if (pendingIncoming) {
    pendingIncoming.power = Math.min(5, pendingIncoming.power + power);
    pendingIncoming.expiresAt = Math.min(pendingIncoming.expiresAt + 600, now + PARRY_WINDOW_MS);
  } else {
    pendingIncoming = {
      power,
      label,
      from,
      expiresAt: now + PARRY_WINDOW_MS,
      totalMs: PARRY_WINDOW_MS
    };
  }
  const bar = $('parry-alert-bar');
  const txt = $('parry-alert-text');
  if (bar && txt) {
    txt.textContent = isCounter
      ? `${from} 反彈攻擊 x${pendingIncoming.power}！快連消抵銷`
      : `${from} 蜂蜜來襲 x${pendingIncoming.power}！連消或 4 消立即反彈`;
    bar.classList.remove('hidden');
  }
  audio.playPick(0);
}

function applyLocalAiTugDelta(deltaFromMe, combo = 1, isCounter = false) {
  if (currentMode !== 'ai_pvp' || !engine.running) return;
  const mult = pvpSuddenDeath ? 1.8 : (pvpOverdrive ? 1.6 : 1.0);
  myTug = Math.max(0, Math.min(100, myTug + deltaFromMe * mult));
  updateTugUI();

  if (myTug >= 100) {
    finishLocalMatch(true, '勢力 100% 完全壓制！成功 KO 軟糖 AI！');
    return;
  }
  if (myTug <= 0) {
    finishLocalMatch(false, '勢力防線被軟糖 AI 壓垮了！');
    return;
  }
  if (pvpSuddenDeath && deltaFromMe > 0 && (combo >= 3 || myTug >= 65)) {
    finishLocalMatch(true, '驟死延長賽一擊絕殺！');
  } else if (pvpSuddenDeath && deltaFromMe < 0 && myTug <= 35) {
    finishLocalMatch(false, '驟死延長賽被軟糖 AI 搶先絕殺！');
  }
}

function formatTime(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

const SCREENS = ['lobby', 'solo-menu', 'pvp-menu', 'waiting', 'game'];

function showScreen(name) {
  for (const s of SCREENS) {
    $(`screen-${s}`).classList.toggle('hidden', s !== name);
  }
  $('app-shell').classList.toggle('in-game', name === 'game');
  if (name !== 'game') {
    $('app-shell').classList.remove('pvp-mode');
  }
}

function getPlayerName() {
  const val = $('input-nickname').value.trim().slice(0, 14);
  if (val) {
    nickname = val;
    localStorage.setItem(NAME_KEY, nickname);
  }
  return nickname;
}

function pulseOpponentHit() {
  for (const id of ['opp-card', 'mobile-opp-strip']) {
    const el = $(id);
    if (!el) continue;
    el.classList.remove('hit-pulse');
    void el.offsetWidth;
    el.classList.add('hit-pulse');
  }
}

function dismissFirstMoveTip() {
  const tip = $('first-move-tip');
  if (tip && !tip.classList.contains('hidden')) {
    tip.classList.add('hidden');
    localStorage.setItem(SEEN_TIP_KEY, '1');
  }
}

// ---- Match-3 Engine Instance ----
const engine = new Match3Engine($('game-canvas'), assets, audio, {
  onScore: ({ score, earned, combo, fever, feverActive }) => {
    dismissFirstMoveTip();
    targetScore = score;
    if (earned >= 220) popHudElement('hud-score');
    const comboEl = $('hud-combo');
    comboEl.textContent = `x${combo}`;
    comboEl.classList.toggle('combo-hot', combo >= 3);
    if (combo >= 2) popHudElement('hud-combo');

    $('hud-fever-text').textContent = feverActive ? 'FEVER 2X!' : `FEVER ${Math.round(fever)}%`;
    $('hud-fever-fill').style.width = `${Math.min(100, fever)}%`;
    $('board-frame').classList.toggle('fever-glow', !!feverActive);

    const milestones = [3000, 5000, 10000, 15000, 25000, 40000];
    for (const m of milestones) {
      if (score >= m && lastMilestoneScore < m) {
        lastMilestoneScore = m;
        audio.playMilestone();
        showRewardRibbon(`突破 ${m.toLocaleString()} 分里程碑！`);
        engine.triggerCelebrationBurst(18);
      }
    }

    if ((currentMode === 'solo_timed' || currentMode === 'solo_endless') && score > bestScore) {
      bestScore = score;
      localStorage.setItem(BEST_KEY, String(bestScore));
      $('best-score-label').textContent = bestScore.toLocaleString();
    }
  },
  onFeverStart: () => {
    showRewardRibbon('FEVER 2X 雙倍狂熱開啟！高連消加成中');
    handleUnlockedAchievements(achievements.recordEvent({ type: 'fever' }));
  },
  onMatchEvent: (evt) => {
    if (evt.isSpecialCombo) {
      showRewardRibbon('雙特效合體大爆發！');
    } else if (evt.rainbows > 0) {
      showRewardRibbon('彩虹星糖全場清盤！');
    } else if (evt.bombs > 0) {
      showRewardRibbon('焦糖炸彈 3x3 爆破！');
    } else if (evt.combo >= 4) {
      showRewardRibbon(`超級連鎖 x${evt.combo} 連擊！`);
    } else if (evt.specialsCreated && evt.specialsCreated.includes('rainbow')) {
      showRewardRibbon('合成彩虹星糖！交換可全場清色');
    } else if (evt.specialsCreated && evt.specialsCreated.includes('bomb')) {
      showRewardRibbon('合成焦糖炸彈！');
    }
    handleUnlockedAchievements(achievements.recordEvent({ type: 'match', ...evt }));
  },
  onFeverChange: (fever, active) => {
    $('hud-fever-text').textContent = active ? 'FEVER 2X!' : `FEVER ${Math.round(fever)}%`;
    $('hud-fever-fill').style.width = `${Math.min(100, fever)}%`;
    $('board-frame').classList.toggle('fever-glow', !!active);
  },
  onMomentumPush: ({ amount, combo }) => {
    if (currentMode === 'pvp') {
      net.sendMomentum(amount, combo, false);
    } else if (currentMode === 'ai_pvp') {
      applyLocalAiTugDelta(amount, combo, false);
    }
  },
  onAttackSend: ({ power, label, combo }) => {
    // Check 2.2s Parry / Counter-Deflect window!
    if (pendingIncoming) {
      const reflected = Math.min(5, Math.max(power, pendingIncoming.power) + 1);
      clearPendingIncoming();
      pulseOpponentHit();
      audio.playMilestone();
      engine.triggerCelebrationBurst(20);
      showRewardRibbon(`完美反彈 COUNTER！蜂蜜 x${reflected} 彈回對手！`);
      if (currentMode === 'pvp') {
        net.sendMomentum(5.5 + reflected * 1.2, combo || 2, true);
        net.sendAttack(reflected, '完美反彈', true);
      } else if (currentMode === 'ai_pvp') {
        applyLocalAiTugDelta(6.5 + reflected * 1.2, combo || 2, true);
      }
      return;
    }

    pulseOpponentHit();
    if (currentMode === 'pvp') {
      net.sendAttack(power, label, false);
      showToast(`發射蜂蜜干擾 x${power} (${label})`);
    } else if (currentMode === 'ai_pvp' && aiState) {
      showToast(`衝擊軟糖 AI！勢力大幅推進 (${label})`);
    }
  },
  onBoardSync: (snapshot) => {
    if (currentMode === 'pvp') {
      net.sendState(snapshot);
    } else if (currentMode === 'ai_pvp' && engine.running) {
      // Victory Path 2 for AI PvP: 120,000 Crown Target Score while holding >= 50% tug
      if (snapshot.score >= CROWN_TARGET_SCORE && myTug >= 50) {
        finishLocalMatch(true, '率先達成 120,000 分皇冠目標！提前奪冠！');
      }
    }
  }
});

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => {
    if (!$('screen-game').classList.contains('hidden')) {
      engine.resize();
    }
  });
  ro.observe($('board-frame'));
}

// ---- Networking Client ----
const net = new RunnNetClient({
  onLobbyStats: ({ online }) => {
    $('stat-online').textContent = String(online);
  },
  onQueueStatus: ({ queuing }) => {
    if (queuing) {
      $('waiting-title').textContent = '正在線上匹配對手...';
      $('waiting-desc').textContent = '只要有另一位玩家加入就會立即開戰';
      $('room-code-box').classList.add('hidden');
      showScreen('waiting');
    }
  },
  onMatchFound: ({ roomCode, opponent }) => {
    audio.playCountdown(true);
    showToast(`配對成功！對手：${opponent}`);
    net.joinRoom(roomCode, getPlayerName());
  },
  onRoomCreated: (roomCode) => {
    $('waiting-title').textContent = '房間已建立';
    $('waiting-desc').textContent = '朋友輸入房號加入後自動倒數開戰';
    $('display-room-code').textContent = roomCode;
    $('room-code-box').classList.remove('hidden');
    showScreen('waiting');
    net.joinRoom(roomCode, getPlayerName());
  },
  onRoomJoined: ({ slot }) => {
    mySlot = slot;
  },
  onRoomState: ({ players }) => {
    const opp = players.find((p) => p.slot !== mySlot);
    if (opp) {
      oppName = opp.name;
      setOpponentName(oppName);
    }
  },
  onMatchCountdown: ({ seed, durationMs, players }) => {
    const opp = players.find((p) => p.slot !== mySlot);
    oppName = opp ? opp.name : '線上對手';
    prepareGameUI('pvp');
    engine.start('pvp', seed);
    engine.locked = true;
    runCountdownUI(3, () => {});
    $('hud-timer').textContent = formatTime(durationMs / 1000);
  },
  onMatchStart: ({ durationMs }) => {
    $('countdown-overlay').classList.add('hidden');
    engine.locked = false;
    startClock(durationMs / 1000, () => {});
  },
  onOpponentSync: ({ score, board }) => {
    oppScore = score;
    updateOpponentHud(score, board);
  },
  onIncomingAttack: ({ power, label, from, isCounter }) => {
    queueIncomingAttack(power, label, from || oppName, !!isCounter);
  },
  onTugUpdate: ({ tug, overdrive, suddenDeath, lastPushSlot, isCounter }) => {
    myTug = mySlot === 0 ? tug : (100 - tug);
    pvpOverdrive = !!overdrive;
    pvpSuddenDeath = !!suddenDeath;
    updateTugUI();
    if (isCounter && lastPushSlot !== mySlot) {
      showToast('對手成功反彈了你的攻勢！');
    }
  },
  onOverdriveStart: () => {
    pvpOverdrive = true;
    updateTugUI();
    audio.playFeverStart();
    showRewardRibbon('FINAL OVERDRIVE！最後 20 秒推力 1.6 倍！');
  },
  onSuddenDeathStart: ({ durationMs }) => {
    pvpSuddenDeath = true;
    pvpOverdrive = true;
    updateTugUI();
    audio.playFeverStart();
    showRewardRibbon('驟死延長賽！率先 3 連擊或推進 65% 直接絕殺！');
    startClock((durationMs || 15000) / 1000, () => {});
  },
  onMatchEnd: ({ winnerSlot, reason, summary }) => {
    stopTimers();
    clearPendingIncoming();
    engine.stop();
    const mySum = summary.find((s) => s.slot === mySlot) || { score: engine.score, maxCombo: engine.maxCombo };
    const oppSum = summary.find((s) => s.slot !== mySlot) || { score: oppScore };

    let title = '平手！';
    let sub = '雙方勢均力敵，再來一場定勝負吧';
    let won = false;
    if (winnerSlot === mySlot) {
      won = true;
      title = reason === 'ko_domination' ? '完全壓制 KO！'
        : reason === 'crown_target' ? '皇冠達標奪勝！'
        : reason === 'sudden_death_ko' ? '驟死賽絕殺勝利！'
        : '對戰勝利！';
      sub = reason === 'ko_domination' ? '勢力推滿 100%，徹底壓垮對手防線！'
        : reason === 'crown_target' ? '率先突破 120,000 分並保持優勢，提前奪冠！'
        : reason === 'sudden_death_ko' ? '在 15 秒驟死賽打出致勝連擊！'
        : reason === 'opponent_left' ? '對手已離開房間，你獲得勝利'
        : '時間到，你的對戰勢力領先對手！';
      audio.playVictory();
      handleUnlockedAchievements(achievements.recordEvent({ type: 'pvp_win' }));
    } else if (winnerSlot !== -1) {
      title = reason === 'ko_domination' ? '防線失守！'
        : reason === 'sudden_death_ko' ? '驟死賽惜敗！'
        : '惜敗！';
      sub = reason === 'ko_domination' ? '對手勢力推滿 100% 壓垮了你的防線'
        : reason === 'crown_target' ? '對手率先突破 120,000 分皇冠目標'
        : reason === 'sudden_death_ko' ? '對手在驟死延長賽搶先一擊絕殺'
        : '時間到，對手勢力略勝一籌';
      audio.playDefeat();
    } else {
      audio.playVictory();
    }

    openResultModal({
      title,
      subtitle: sub,
      emblem: won ? '/assets/ui-crown.png' : '/assets/ui-pvp-crest.png',
      myScore: mySum.score,
      maxCombo: mySum.maxCombo,
      oppScore: oppSum.score,
      showOpp: true,
      canRematch: true
    });
  },
  onOpponentRematch: () => {
    $('rematch-note').textContent = '對手已準備好再來一局！';
    $('rematch-note').classList.remove('hidden');
  },
  onRoomError: (msg) => {
    showToast(msg);
    showScreen('pvp-menu');
  }
});

// ---- Game Lifecycle Helpers ----

function stopTimers() {
  clearInterval(gameTimerInterval);
  gameTimerInterval = null;
  clearInterval(aiInterval);
  aiInterval = null;
  clearTimeout(aiOverdriveTimer);
  aiOverdriveTimer = null;
}

function setOpponentName(name) {
  $('opp-name').textContent = name;
  $('mob-opp-name').textContent = name;
}

function prepareGameUI(mode) {
  currentMode = mode;
  stopTimers();
  $('modal-result').classList.add('hidden');
  $('rematch-note').classList.add('hidden');
  $('audio-popover').classList.add('hidden');

  const isPvp = mode === 'pvp' || mode === 'ai_pvp';
  $('opponent-panel').classList.toggle('hidden', !isPvp);
  $('mobile-opp-strip').classList.toggle('hidden', !isPvp);
  $('pvp-tug-wrap').classList.toggle('hidden', !isPvp);
  $('btn-restart-solo').classList.toggle('hidden', isPvp);
  clearPendingIncoming();
  myTug = 50;
  pvpOverdrive = false;
  pvpSuddenDeath = false;
  updateTugUI();

  $('hud-timer-label').textContent = mode === 'solo_endless' ? '時間' : '剩餘';
  targetScore = 0;
  displayedScore = 0;
  lastMilestoneScore = 0;
  achievements.resetSessionTracking();
  $('hud-score').textContent = '0';
  $('hud-combo').textContent = 'x0';
  $('hud-combo').classList.remove('combo-hot');
  $('reward-ribbon')?.classList.add('hidden');
  $('hud-fever-text').textContent = 'FEVER 0%';
  $('hud-fever-fill').style.width = '0%';

  $('board-frame').classList.remove('fever-glow');

  // Show gentle first-move tip only if player hasn't made a match yet
  const tip = $('first-move-tip');
  if (tip) {
    tip.classList.toggle('hidden', !!localStorage.getItem(SEEN_TIP_KEY));
  }

  showScreen('game');
  $('app-shell').classList.toggle('pvp-mode', isPvp);

  if (isPvp) {
    oppScore = 0;
    oppHp = 100;
    setOpponentName(mode === 'ai_pvp' ? '焦糖布丁 AI' : oppName);
    updateOpponentHud(0, Array.from({ length: 64 }, () => Math.floor(Math.random() * 6)));
  }

  requestAnimationFrame(() => engine.resize());
}

function updateOpponentHud(score, board) {
  const sTxt = Number(score || 0).toLocaleString();
  $('opp-score').textContent = sTxt;
  $('mob-opp-score').textContent = sTxt;
  if (board && board.length) {
    renderMiniBoard($('opp-canvas'), board);
    renderMiniBoard($('mob-opp-canvas'), board);
  }
}

function runCountdownUI(seconds, onDone) {
  const overlay = $('countdown-overlay');
  const txt = $('countdown-text');
  overlay.classList.remove('hidden');
  let cur = seconds;
  txt.textContent = String(cur);
  audio.playCountdown(false);

  const iv = setInterval(() => {
    cur--;
    if (cur > 0) {
      txt.textContent = String(cur);
      audio.playCountdown(false);
    } else if (cur === 0) {
      txt.textContent = 'GO!';
      audio.playCountdown(true);
    } else {
      clearInterval(iv);
      overlay.classList.add('hidden');
      onDone?.();
    }
  }, 850);
}

function startClock(seconds, onExpire) {
  clearInterval(gameTimerInterval);
  if (currentMode === 'solo_endless') {
    const started = Date.now();
    $('hud-timer').textContent = '00:00';
    gameTimerInterval = setInterval(() => {
      $('hud-timer').textContent = formatTime((Date.now() - started) / 1000);
    }, 500);
    return;
  }

  gameTimerEnd = Date.now() + seconds * 1000;
  $('hud-timer').textContent = formatTime(seconds);
  gameTimerInterval = setInterval(() => {
    const left = (gameTimerEnd - Date.now()) / 1000;
    $('hud-timer').textContent = formatTime(left);
    if (left <= 0) {
      clearInterval(gameTimerInterval);
      onExpire?.();
    }
  }, 250);
}

function startSolo(mode) {
  audio.unlock();
  net.leaveQueue();
  net.leaveRoom();
  prepareGameUI(mode);
  engine.start(mode);
  audio.playCountdown(true);
  startClock(120, () => {
    engine.stop();
    audio.playVictory();
    openResultModal({
      title: '時間到！',
      subtitle: engine.score >= bestScore && engine.score > 0 ? '刷新個人最高紀錄！' : '精彩的一局，再挑戰更高連擊吧',
      emblem: '/assets/ui-crown.png',
      myScore: engine.score,
      maxCombo: engine.maxCombo,
      showOpp: false,
      canRematch: false
    });
  });
}

function startAiDuel() {
  audio.unlock();
  net.leaveQueue();
  net.leaveRoom();
  prepareGameUI('ai_pvp');
  engine.start('ai_pvp');
  engine.locked = true;

  aiState = {
    score: 0,
    board: Array.from({ length: 64 }, () => Math.floor(Math.random() * 6))
  };
  updateOpponentHud(0, aiState.board);

  runCountdownUI(3, () => {
    engine.locked = false;
    aiOverdriveTimer = setTimeout(() => {
      if (!engine.running) return;
      pvpOverdrive = true;
      updateTugUI();
      audio.playFeverStart();
      showRewardRibbon('FINAL OVERDRIVE！最後 20 秒推力 1.6 倍！');
    }, 70000);

    startClock(90, () => {
      if (!engine.running) return;
      if (Math.abs(myTug - 50) <= 2) {
        pvpSuddenDeath = true;
        pvpOverdrive = true;
        updateTugUI();
        audio.playFeverStart();
        showRewardRibbon('驟死延長賽！率先 3 連擊或推進 65% 直接絕殺！');
        startClock(15, () => {
          const won = myTug > 50 || (myTug === 50 && engine.score >= aiState.score);
          finishLocalMatch(won, won ? '延長賽時間到，你的對戰勢力領先！' : '延長賽時間到，軟糖 AI 險勝一籌');
        });
        return;
      }
      const won = myTug > 50 || (myTug === 50 && engine.score >= aiState.score);
      finishLocalMatch(won, won ? '時間到，你的對戰勢力領先軟糖 AI！' : '時間到，軟糖 AI 勢力略勝一籌');
    });

    aiInterval = setInterval(() => {
      if (!engine.running || !aiState) return;
      const gain = 110 + Math.floor(Math.random() * 190);
      aiState.score += gain;
      for (let i = 0; i < 6; i++) {
        aiState.board[Math.floor(Math.random() * 64)] = Math.floor(Math.random() * 6);
      }
      updateOpponentHud(aiState.score, aiState.board);

      // AI pushes tug gently each turn
      applyLocalAiTugDelta(-(2.2 + Math.random() * 2.2), 1, false);
      if (!engine.running) return;

      if (aiState.score >= CROWN_TARGET_SCORE && myTug < 50) {
        finishLocalMatch(false, '軟糖 AI 率先突破 120,000 分皇冠目標！');
        return;
      }

      if (Math.random() < 0.22) {
        queueIncomingAttack(1, 'AI 連擊', '焦糖布丁 AI', false);
      }
    }, 2800);
  });
}

function finishLocalMatch(won, subtitle) {
  stopTimers();
  clearPendingIncoming();
  engine.stop();
  if (won) {
    audio.playVictory();
    handleUnlockedAchievements(achievements.recordEvent({ type: 'pvp_win' }));
  } else {
    audio.playDefeat();
  }
  openResultModal({
    title: won ? '對戰勝利！' : '挑戰惜敗',
    subtitle,
    emblem: won ? '/assets/ui-crown.png' : '/assets/ui-pvp-crest.png',
    myScore: engine.score,
    maxCombo: engine.maxCombo,
    oppScore: aiState ? aiState.score : 0,
    showOpp: true,
    canRematch: false
  });
}

function openResultModal({ title, subtitle, emblem, myScore, maxCombo, oppScore: os, showOpp, canRematch }) {
  $('result-title').textContent = title;
  $('result-subtitle').textContent = subtitle;
  $('result-emblem').src = emblem;
  $('res-my-score').textContent = Number(myScore || 0).toLocaleString();
  $('res-max-combo').textContent = `x${maxCombo || 0}`;
  $('res-opp-box').classList.toggle('hidden', !showOpp);
  if (showOpp) $('res-opp-score').textContent = Number(os || 0).toLocaleString();
  const unlockedWrap = $('result-unlocked-wrap');
  const unlockedList = $('result-unlocked-list');
  if (unlockedWrap && unlockedList) {
    if (achievements.sessionUnlocked.length > 0) {
      unlockedList.innerHTML = achievements.sessionUnlocked.map((a) => `
        <span class="result-ach-chip">
          <img src="${a.icon}" alt="" />
          <span>${a.title} (+${a.bonus.toLocaleString()})</span>
        </span>
      `).join('');
      unlockedWrap.classList.remove('hidden');
    } else {
      unlockedWrap.classList.add('hidden');
    }
  }
  $('btn-play-again').textContent = canRematch ? '邀請再戰' : '再來一局';
  $('modal-result').classList.remove('hidden');
}

// ---- Progressive Navigation & UI Bindings ----

$('btn-enter-solo').addEventListener('click', () => {
  audio.unlock();
  audio.playPick(2);
  showScreen('solo-menu');
});

$('btn-enter-pvp').addEventListener('click', () => {
  audio.unlock();
  audio.playPick(5);
  showScreen('pvp-menu');
});

$('btn-back-solo').addEventListener('click', () => showScreen('lobby'));
$('btn-back-pvp').addEventListener('click', () => showScreen('lobby'));

$('btn-open-ach').addEventListener('click', () => {
  audio.unlock();
  audio.playPick(4);
  renderAchievementsModal();
  $('modal-achievements').classList.remove('hidden');
});

$('btn-close-ach').addEventListener('click', () => {
  audio.playPick(1);
  $('modal-achievements').classList.add('hidden');
});

$('modal-achievements').addEventListener('click', (e) => {
  if (e.target === $('modal-achievements')) {
    $('modal-achievements').classList.add('hidden');
  }
});

$('btn-open-guide').addEventListener('click', () => {
  audio.unlock();
  $('modal-guide').classList.remove('hidden');
});
$('btn-close-guide').addEventListener('click', () => {
  $('modal-guide').classList.add('hidden');
});

$('btn-solo-timed').addEventListener('click', () => startSolo('solo_timed'));
$('btn-solo-endless').addEventListener('click', () => startSolo('solo_endless'));
$('btn-ai-duel').addEventListener('click', () => startAiDuel());
$('btn-waiting-ai').addEventListener('click', () => startAiDuel());

$('btn-quick-match').addEventListener('click', () => {
  audio.unlock();
  audio.playPick(3);
  net.joinQueue(getPlayerName());
});

$('btn-create-room').addEventListener('click', () => {
  audio.unlock();
  audio.playPick(4);
  net.createPrivateRoom(getPlayerName());
});

$('btn-join-room').addEventListener('click', () => {
  audio.unlock();
  const code = $('input-room-code').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 3) {
    showToast('請輸入有效的房間代碼');
    return;
  }
  audio.playPick(5);
  $('waiting-title').textContent = `正在加入房間 ${code}...`;
  $('waiting-desc').textContent = '連線成功後將立刻開始對戰';
  $('room-code-box').classList.add('hidden');
  showScreen('waiting');
  net.joinRoom(code, getPlayerName());
});

$('btn-copy-room').addEventListener('click', () => {
  const code = $('display-room-code').textContent.trim();
  const shareUrl = `${location.origin}/?room=${encodeURIComponent(code)}`;
  navigator.clipboard?.writeText(shareUrl).then(
    () => showToast('已複製邀請連結！傳給朋友點開就能對戰'),
    () => showToast(`房間代碼：${code}`)
  );
});

$('btn-cancel-wait').addEventListener('click', () => {
  net.leaveQueue();
  net.leaveRoom();
  showScreen('pvp-menu');
});

$('btn-restart-solo').addEventListener('click', () => startSolo(currentMode));

const goLobby = () => {
  stopTimers();
  engine.stop();
  net.leaveQueue();
  net.leaveRoom();
  $('modal-result').classList.add('hidden');
  $('modal-guide').classList.add('hidden');
  showScreen('lobby');
};

$('btn-leave-game').addEventListener('click', goLobby);
$('btn-home').addEventListener('click', goLobby);
$('btn-result-lobby').addEventListener('click', goLobby);

$('btn-play-again').addEventListener('click', () => {
  if (currentMode === 'pvp') {
    net.requestRematch();
    $('rematch-note').textContent = '已送出再戰邀請，等待對手確認...';
    $('rematch-note').classList.remove('hidden');
  } else if (currentMode === 'ai_pvp') {
    startAiDuel();
  } else {
    startSolo(currentMode);
  }
});

// Audio Mixer Controls
$('btn-audio-panel').addEventListener('click', () => {
  audio.unlock();
  $('audio-popover').classList.toggle('hidden');
});
$('btn-close-audio').addEventListener('click', () => {
  $('audio-popover').classList.add('hidden');
});
$('rng-sfx').addEventListener('input', (e) => {
  audio.setSfxVolume(Number(e.target.value) / 100);
});
$('rng-bgm').addEventListener('input', (e) => {
  audio.setBgmVolume(Number(e.target.value) / 100);
});
$('btn-toggle-bgm').addEventListener('click', () => {
  audio.unlock();
  audio.setBgmEnabled(!audio.bgmEnabled);
  $('btn-toggle-bgm').textContent = audio.bgmEnabled ? '配樂：開啟' : '配樂：關閉';
});
$('btn-toggle-mute').addEventListener('click', () => {
  audio.unlock();
  audio.setMuted(!audio.muted);
  $('btn-toggle-mute').textContent = audio.muted ? '取消靜音' : '靜音';
});

window.addEventListener('resize', () => {
  if (!$('screen-game').classList.contains('hidden')) {
    engine.resize();
  }
});

// Main 60fps Animation Loop
let lastFrame = performance.now();
function loop(now) {
  const dt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (!$('screen-game').classList.contains('hidden')) {
    engine.update(dt, now);
    engine.render(now);
    if (displayedScore !== targetScore) {
      const diff = targetScore - displayedScore;
      const step = Math.max(12, Math.ceil(Math.abs(diff) * Math.min(1, dt * 16)));
      displayedScore = Math.abs(diff) <= step ? targetScore : displayedScore + Math.sign(diff) * step;
      $('hud-score').textContent = displayedScore.toLocaleString();
    }
    if (pendingIncoming && engine.running) {
      const left = pendingIncoming.expiresAt - now;
      if (left <= 0) {
        const atk = pendingIncoming;
        clearPendingIncoming();
        engine.receiveAttack(atk.power, atk.label);
        showToast(`${atk.from} 的蜂蜜鎖落下！消除鄰近方塊即可解開`);
      } else {
        const pct = Math.max(0, Math.min(100, (left / pendingIncoming.totalMs) * 100));
        $('parry-fill').style.width = `${pct}%`;
      }
    }
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Connect global matchmaking lobby & check ?room= invite link
net.connectLobby(nickname);
const urlParams = new URLSearchParams(location.search);
const inviteRoom = urlParams.get('room');
if (inviteRoom) {
  const cleanCode = inviteRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (cleanCode.length >= 3) {
    $('input-room-code').value = cleanCode;
    $('waiting-title').textContent = `正在加入邀請房間 ${cleanCode}...`;
    $('waiting-desc').textContent = '連線成功後立即開始雙人對戰';
    showScreen('waiting');
    net.joinRoom(cleanCode, nickname);
  }
}
