/**
 * Wusper Runn - Persistent Achievement & Reward System
 * Tracks per-round and lifetime milestones, awards live bonus points,
 * and returns newly unlocked badges for rich visual & acoustic feedback.
 */

const STORAGE_KEY = 'wusper_runn_achievements_v1';

export const ACHIEVEMENTS = [
  {
    id: 'first_pop',
    title: '初次彈消',
    desc: '完成第一次果凍直線消除',
    bonus: 500,
    icon: '/assets/tile-strawberry.png',
    tier: 'bronze',
    progress: (s) => ({ cur: Math.min(1, s.totalMatches), max: 1 })
  },
  {
    id: 'combo_3',
    title: 'Q 彈三連擊',
    desc: '單次連鎖達成 3 連擊',
    bonus: 800,
    icon: '/assets/tile-mango.png',
    tier: 'bronze',
    progress: (s) => ({ cur: Math.min(3, s.bestCombo), max: 3 })
  },
  {
    id: 'combo_5',
    title: '軟糖風暴',
    desc: '單次連鎖達成 5 連擊',
    bonus: 1500,
    icon: '/assets/ui-trophy.png',
    tier: 'silver',
    progress: (s) => ({ cur: Math.min(5, s.bestCombo), max: 5 })
  },
  {
    id: 'combo_7',
    title: '莊園傳說連擊',
    desc: '單次連鎖達成 7 連擊以上',
    bonus: 2500,
    icon: '/assets/ui-crown.png',
    tier: 'gold',
    progress: (s) => ({ cur: Math.min(7, s.bestCombo), max: 7 })
  },
  {
    id: 'make_bomb',
    title: '焦糖爆破手',
    desc: '引爆一顆焦糖炸彈',
    bonus: 800,
    icon: '/assets/tile-bomb.png',
    tier: 'bronze',
    progress: (s) => ({ cur: Math.min(1, s.bombsTriggered), max: 1 })
  },
  {
    id: 'make_rainbow',
    title: '彩虹星糖師',
    desc: '發動一顆彩虹星糖全場清盤',
    bonus: 1200,
    icon: '/assets/tile-rainbow.png',
    tier: 'silver',
    progress: (s) => ({ cur: Math.min(1, s.rainbowsTriggered), max: 1 })
  },
  {
    id: 'special_combo',
    title: '雙特效奇蹟',
    desc: '交換兩顆特效果凍觸發合體爆發',
    bonus: 1800,
    icon: '/assets/ui-trophy.png',
    tier: 'gold',
    progress: (s) => ({ cur: Math.min(1, s.specialCombos), max: 1 })
  },
  {
    id: 'fever_first',
    title: '狂熱時刻',
    desc: '首次進入 FEVER 雙倍狂熱模式',
    bonus: 800,
    icon: '/assets/tile-peach.png',
    tier: 'bronze',
    progress: (s) => ({ cur: Math.min(1, s.feverCount), max: 1 })
  },
  {
    id: 'score_5k',
    title: '五千分好手',
    desc: '單局分數突破 5,000 分',
    bonus: 1000,
    icon: '/assets/ui-trophy.png',
    tier: 'silver',
    progress: (s) => ({ cur: Math.min(5000, s.bestScore), max: 5000 })
  },
  {
    id: 'score_15k',
    title: '萬五軟糖大師',
    desc: '單局分數突破 15,000 分',
    bonus: 2000,
    icon: '/assets/ui-crown.png',
    tier: 'gold',
    progress: (s) => ({ cur: Math.min(15000, s.bestScore), max: 15000 })
  },
  {
    id: 'total_200',
    title: '果凍收割者',
    desc: '累計消除 200 顆果凍',
    bonus: 1000,
    icon: '/assets/tile-matcha.png',
    tier: 'silver',
    progress: (s) => ({ cur: Math.min(200, s.totalTilesCleared), max: 200 })
  },
  {
    id: 'pvp_win',
    title: '莊園決鬥勝者',
    desc: '贏得一場雙人對戰或 AI 練習賽',
    bonus: 1500,
    icon: '/assets/ui-pvp-crest.png',
    tier: 'gold',
    progress: (s) => ({ cur: Math.min(1, s.pvpWins), max: 1 })
  }
];

function defaultState() {
  return {
    unlocked: {},
    stats: {
      totalMatches: 0,
      totalTilesCleared: 0,
      bestCombo: 0,
      bestScore: 0,
      bombsTriggered: 0,
      rainbowsTriggered: 0,
      specialCombos: 0,
      feverCount: 0,
      pvpWins: 0
    }
  };
}

export class AchievementManager {
  constructor() {
    this.state = this._load();
    this.sessionUnlocked = [];
  }

  _load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        unlocked: parsed.unlocked || {},
        stats: { ...defaultState().stats, ...(parsed.stats || {}) }
      };
    } catch {
      return defaultState();
    }
  }

  _save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {}
  }

  resetSessionTracking() {
    this.sessionUnlocked = [];
  }

  getUnlockedCount() {
    return Object.keys(this.state.unlocked).length;
  }

  getTotalCount() {
    return ACHIEVEMENTS.length;
  }

  getListWithStatus() {
    return ACHIEVEMENTS.map((a) => {
      const unlockedAt = this.state.unlocked[a.id] || null;
      const prog = a.progress(this.state.stats);
      return {
        ...a,
        unlocked: !!unlockedAt,
        unlockedAt,
        cur: prog.cur,
        max: prog.max
      };
    });
  }

  recordEvent(evt) {
    const s = this.state.stats;
    if (evt.type === 'match') {
      s.totalMatches += 1;
      s.totalTilesCleared += (evt.count || 0);
      if ((evt.combo || 0) > s.bestCombo) s.bestCombo = evt.combo;
      if ((evt.score || 0) > s.bestScore) s.bestScore = evt.score;
      if (evt.bombs) s.bombsTriggered += evt.bombs;
      if (evt.rainbows) s.rainbowsTriggered += evt.rainbows;
      if (evt.isSpecialCombo) s.specialCombos += 1;
    } else if (evt.type === 'fever') {
      s.feverCount += 1;
    } else if (evt.type === 'score') {
      if ((evt.score || 0) > s.bestScore) s.bestScore = evt.score;
    } else if (evt.type === 'pvp_win') {
      s.pvpWins += 1;
    }

    const newlyUnlocked = [];
    for (const a of ACHIEVEMENTS) {
      if (this.state.unlocked[a.id]) continue;
      const p = a.progress(s);
      if (p.cur >= p.max) {
        this.state.unlocked[a.id] = Date.now();
        newlyUnlocked.push(a);
        this.sessionUnlocked.push(a);
      }
    }

    this._save();
    return newlyUnlocked;
  }
}
