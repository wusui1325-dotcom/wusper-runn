/**
 * Wusper Runn - Q-Elastic Cartoon Match-3 Core Engine
 * 8x8 straight-line Match-3 with spring squash-and-stretch physics, live drag tether,
 * hitstop, directional camera shake, shockwaves, droplets, special pieces (Line, Bomb, Rainbow),
 * Honey Jam PvP attacks, Fever Mode, and click/drag/touch controls.
 */

export const GRID_SIZE = 8;
export const TILE_TYPES = 6;

export const TILE_META = [
  { id: 0, key: 'strawberry', name: '草莓麻糬', color: '#E84A5F', light: '#FF9EAA' },
  { id: 1, key: 'mango',      name: '芒果布丁', color: '#F5A623', light: '#FFE08A' },
  { id: 2, key: 'matcha',     name: '抹茶果凍', color: '#6DBE45', light: '#B8EC8A' },
  { id: 3, key: 'blueberry',  name: '藍莓泡泡', color: '#3898E8', light: '#99D6FF' },
  { id: 4, key: 'grape',      name: '葡萄芋圓', color: '#9B65D8', light: '#D8B8FF' },
  { id: 5, key: 'peach',      name: '蜜桃泡芙', color: '#F48466', light: '#FFC3B0' }
];

function createRng(seed) {
  let a = (seed >>> 0) || (Date.now() >>> 0);
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let nextTileUid = 1;

export class Match3Engine {
  constructor(canvas, assets, audio, hooks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.assets = assets;
    this.audio = audio;
    this.hooks = hooks;

    this.grid = [];
    this.rng = Math.random;
    this.activeTypes = [0, 1, 2, 3, 4];
    this.feverDurationMs = 10500;

    this.running = false;
    this.locked = false;
    this.mode = 'solo_timed';

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.moves = 0;
    this.hp = 100;
    this.fever = 0;
    this.feverActive = false;
    this.feverEndAt = 0;

    this.viewSize = 560;
    this.boardPad = 12;
    this.cellSize = 64;
    this.boardOriginX = 0;
    this.boardOriginY = 0;

    // Input & tactile drag tether state
    this.selected = null;
    this.dragStart = null;
    this.dragOffset = { x: 0, y: 0 };
    this.hoverCell = null;
    this.lastActionAt = performance.now();
    this.hintPair = null;

    // Juice / FX state
    this.hitstopUntil = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.shakeMag = 0;
    this.boardScale = 1;
    this.vBoardScale = 0;
    this.flashAlpha = 0;
    this.flashColor = '#FFF3C4';
    this.boardScale = 1;
    this.vBoardScale = 0;
    this.particles = [];
    this.rings = [];
    this.beams = [];
    this.floaters = [];

    this.swapAnim = null;
    this.clearAnim = null;
    this.pendingResolve = false;
    this.fallActive = false;

    this._bindInput();
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.max(220, Math.floor(Math.min(rect.width, rect.height)));
    if (size === this.viewSize && this.canvas.width === Math.floor(size * dpr)) return;

    this.canvas.width = Math.floor(size * dpr);
    this.canvas.height = Math.floor(size * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.viewSize = size;
    this.boardPad = Math.max(6, Math.round(size * 0.024));
    this.cellSize = (size - this.boardPad * 2) / GRID_SIZE;
    this.boardOriginX = this.boardPad;
    this.boardOriginY = this.boardPad;
  }

  start(mode, seed = null) {
    this.mode = mode;
    this.rng = seed != null ? createRng(seed) : Math.random;
    // Select 5 out of 6 jelly flavors per round (seeded for fair PvP) to boost match & cascade density
    const pool = [0, 1, 2, 3, 4, 5];
    const dropIdx = Math.floor(this.rng() * pool.length);
    pool.splice(dropIdx, 1);
    this.activeTypes = pool;
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.moves = 0;
    this.hp = 100;
    this.fever = 0;
    this.feverActive = false;
    this.feverEndAt = 0;
    this.selected = null;
    this.dragStart = null;
    this.dragOffset = { x: 0, y: 0 };
    this.hintPair = null;
    this.swapAnim = null;
    this.clearAnim = null;
    this.particles = [];
    this.rings = [];
    this.beams = [];
    this.floaters = [];
    this.locked = false;
    this.running = true;
    this.lastActionAt = performance.now();

    this._initBoard();
    this._emitSync();
  }

  stop() {
    this.running = false;
    this.selected = null;
    this.dragStart = null;
    this.dragOffset = { x: 0, y: 0 };
  }

  _makeTile(r, c, type, special = 'none', spawnRowOffset = 0) {
    return {
      uid: nextTileUid++,
      type,
      special,
      jammed: false,
      r,
      c,
      x: c,
      y: r - spawnRowOffset,
      vy: 0,
      scaleX: 1,
      scaleY: 1,
      vScaleX: 0,
      vScaleY: 0,
      rot: 0,
      vRot: 0,
      alpha: 1,
      wobblePhase: Math.random() * Math.PI * 2,
      falling: spawnRowOffset > 0
    };
  }

  _randomActiveType() {
    const pool = this.activeTypes && this.activeTypes.length ? this.activeTypes : [0, 1, 2, 3, 4];
    return pool[Math.floor(this.rng() * pool.length)];
  }

  _pickRefillType(r, c) {
    // Cascade-friendly neighbor affinity that boosts multi-matches while preventing runaway infinite loops
    let affinity = this.feverActive ? 0.50 : 0.38;
    if (this.combo >= 8) affinity = 0;
    else if (this.combo === 7) affinity = 0.10;
    else if (this.combo === 6) affinity = 0.22;

    if (affinity > 0 && this.rng() < affinity) {
      const candidates = [];
      const below = r + 1 < GRID_SIZE ? this.grid[r + 1][c] : null;
      const left = c > 0 ? this.grid[r][c - 1] : null;
      const right = c + 1 < GRID_SIZE ? this.grid[r][c + 1] : null;
      const below2 = r + 2 < GRID_SIZE ? this.grid[r + 2][c] : null;
      if (below && below.special !== 'rainbow') {
        candidates.push(below.type);
        // Extra weight when two of the same color sit right below, encouraging vertical cascades
        if (below2 && below2.type === below.type) candidates.push(below.type);
      }
      if (left && left.special !== 'rainbow') candidates.push(left.type);
      if (right && right.special !== 'rainbow') candidates.push(right.type);
      if (candidates.length > 0) {
        return candidates[Math.floor(this.rng() * candidates.length)];
      }
    }
    return this._randomActiveType();
  }

  _initBoard() {
    this.grid = Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(null));
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        let type;
        let guard = 0;
        do {
          // 34% clustering affinity to seed rich opening multi-match setups without pre-matching
          if (guard === 0 && this.rng() < 0.34) {
            const near = [];
            if (c > 0 && this.grid[r][c - 1]) near.push(this.grid[r][c - 1].type);
            if (r > 0 && this.grid[r - 1][c]) near.push(this.grid[r - 1][c].type);
            type = near.length ? near[Math.floor(this.rng() * near.length)] : this._randomActiveType();
          } else {
            type = this._randomActiveType();
          }
          guard++;
        } while (
          guard < 25 &&
          ((c >= 2 && this.grid[r][c - 1]?.type === type && this.grid[r][c - 2]?.type === type) ||
           (r >= 2 && this.grid[r - 1][c]?.type === type && this.grid[r - 2][c]?.type === type))
        );
        const tile = this._makeTile(r, c, type, 'none', (GRID_SIZE - r) * 0.42 + 1.5);
        this.grid[r][c] = tile;
      }
    }
    if (!this._findAnyValidMove()) {
      this._shuffleBoard(false);
    }
    this.fallActive = true;
  }

  // ---- Input Handling (Click + Squishy Drag Tether + Touch Swipe) ----

  _bindInput() {
    const getCell = (clientX, clientY) => {
      const rect = this.canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const c = Math.floor((px - this.boardOriginX) / this.cellSize);
      const r = Math.floor((py - this.boardOriginY) / this.cellSize);
      if (r < 0 || r >= GRID_SIZE || c < 0 || c >= GRID_SIZE) return null;
      return { r, c, px, py };
    };

    const onDown = (clientX, clientY) => {
      this.audio.unlock();
      if (!this.running || this.locked || this.swapAnim || this.clearAnim || this.fallActive) return;
      const hit = getCell(clientX, clientY);
      if (!hit) return;
      const tile = this.grid[hit.r][hit.c];
      if (!tile) return;

      this.lastActionAt = performance.now();
      this.hintPair = null;

      // Tactile squish + subtle ripple on touch
      tile.scaleX = 1.24;
      tile.scaleY = 0.78;
      this._spawnRing(hit.r, hit.c, TILE_META[tile.type]?.light || '#FFE28A', 0.55);
      this.audio.playPick(hit.c);

      if (this.selected) {
        const dr = Math.abs(this.selected.r - hit.r);
        const dc = Math.abs(this.selected.c - hit.c);
        if (dr + dc === 1) {
          this._attemptSwap(this.selected.r, this.selected.c, hit.r, hit.c);
          this.selected = null;
          this.dragStart = null;
          this.dragOffset = { x: 0, y: 0 };
          return;
        } else if (dr === 0 && dc === 0) {
          this.selected = null;
          this.dragStart = null;
          this.dragOffset = { x: 0, y: 0 };
          return;
        }
      }

      this.selected = { r: hit.r, c: hit.c };
      this.dragStart = hit;
      this.dragOffset = { x: 0, y: 0 };
    };

    const onMove = (clientX, clientY) => {
      const hit = getCell(clientX, clientY);
      this.hoverCell = hit ? { r: hit.r, c: hit.c } : null;

      if (!this.dragStart || !this.running || this.locked || this.swapAnim || this.clearAnim || this.fallActive) return;
      const rect = this.canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const dx = px - this.dragStart.px;
      const dy = py - this.dragStart.py;
      const maxPull = this.cellSize * 0.22;

      // Elastic tether pull preview before swap threshold triggers!
      this.dragOffset = {
        x: Math.max(-maxPull, Math.min(maxPull, dx * 0.5)),
        y: Math.max(-maxPull, Math.min(maxPull, dy * 0.5))
      };

      const threshold = this.cellSize * 0.24;
      if (Math.hypot(dx, dy) >= threshold) {
        let nr = this.dragStart.r;
        let nc = this.dragStart.c;
        if (Math.abs(dx) > Math.abs(dy)) {
          nc += dx > 0 ? 1 : -1;
        } else {
          nr += dy > 0 ? 1 : -1;
        }
        const sr = this.dragStart.r;
        const sc = this.dragStart.c;
        this.dragStart = null;
        this.dragOffset = { x: 0, y: 0 };
        this.selected = null;
        if (nr >= 0 && nr < GRID_SIZE && nc >= 0 && nc < GRID_SIZE) {
          this._attemptSwap(sr, sc, nr, nc);
        }
      }
    };

    const onUp = () => {
      this.dragStart = null;
      this.dragOffset = { x: 0, y: 0 };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture?.(e.pointerId);
      onDown(e.clientX, e.clientY);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      onMove(e.clientX, e.clientY);
    });
    this.canvas.addEventListener('pointerup', onUp);
    this.canvas.addEventListener('pointercancel', onUp);
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverCell = null;
    });
  }

  // ---- Swap & Match-3 Resolution ----

  _attemptSwap(r1, c1, r2, c2) {
    const a = this.grid[r1][c1];
    const b = this.grid[r2][c2];
    if (!a || !b) return;
    if (a.jammed || b.jammed) {
      if (a.jammed) { a.vRot = 0.26; a.scaleX = 1.15; a.scaleY = 0.88; }
      if (b.jammed) { b.vRot = -0.26; b.scaleX = 1.15; b.scaleY = 0.88; }
      this.audio.playInvalid();
      return;
    }

    this.audio.playSwap((c1 + c2) * 0.5);
    this.swapAnim = {
      r1, c1, r2, c2,
      a, b,
      t: 0,
      dur: 0.135,
      reverting: false
    };
  }

  _commitSwapLogic(r1, c1, r2, c2) {
    const a = this.grid[r1][c1];
    const b = this.grid[r2][c2];
    this.grid[r1][c1] = b;
    this.grid[r2][c2] = a;
    if (a) { a.r = r2; a.c = c2; a.x = c2; a.y = r2; }
    if (b) { b.r = r1; b.c = c1; b.x = c1; b.y = r1; }

    const isRainbowSwap = a.special === 'rainbow' || b.special === 'rainbow';
    const isDualSpecial = a.special !== 'none' && b.special !== 'none';

    if (isRainbowSwap || isDualSpecial) {
      this.moves++;
      this.combo = 1;
      this._triggerSpecialCombo(a, b);
      return true;
    }

    const groups = this._findMatchGroups();
    if (groups.length === 0) {
      this.grid[r1][c1] = a;
      this.grid[r2][c2] = b;
      if (a) { a.r = r1; a.c = c1; }
      if (b) { b.r = r2; b.c = c2; }
      this.audio.playInvalid();
      return false;
    }

    this.moves++;
    this.combo = 0;
    this._resolveMatches(groups, { r: r2, c: c2 }, { r: r1, c: c1 });
    return true;
  }

  _triggerSpecialCombo(a, b) {
    const toClear = new Set();
    const key = (r, c) => `${r},${c}`;
    const addCell = (r, c) => {
      if (r >= 0 && r < GRID_SIZE && c >= 0 && c < GRID_SIZE && this.grid[r][c]) {
        toClear.add(key(r, c));
      }
    };

    const ar = a.r, ac = a.c, br = b.r, bc = b.c;
    addCell(ar, ac);
    addCell(br, bc);

    if (a.special === 'rainbow' && b.special === 'rainbow') {
      for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) addCell(r, c);
      }
      this.audio.playRainbow();
      this._addJuice(ar, ac, 18, 75, '#FFF0A8', 'RAINBOW NOVA!');
    } else if (a.special === 'rainbow' || b.special === 'rainbow') {
      const other = a.special === 'rainbow' ? b : a;
      const targetType = other.type;
      const upgradeSpecial = other.special !== 'none' ? other.special : null;
      for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
          const t = this.grid[r][c];
          if (t && t.type === targetType) {
            if (upgradeSpecial === 'bomb') {
              for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) addCell(r + dr, c + dc);
              }
            } else if (upgradeSpecial === 'lineH' || upgradeSpecial === 'lineV') {
              for (let k = 0; k < GRID_SIZE; k++) { addCell(r, k); addCell(k, c); }
            } else {
              addCell(r, c);
            }
          }
        }
      }
      this.audio.playRainbow();
      this._addJuice(other.r, other.c, 15, 70, '#FFF3B0', 'PRISM BURST!');
    } else if (a.special === 'bomb' && b.special === 'bomb') {
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) addCell(ar + dr, ac + dc);
      }
      this.audio.playBomb(ac);
      this._addJuice(ar, ac, 16, 65, '#FFD38A', 'MEGA BOMB!');
    } else if (
      (a.special === 'bomb' && (b.special === 'lineH' || b.special === 'lineV')) ||
      (b.special === 'bomb' && (a.special === 'lineH' || a.special === 'lineV'))
    ) {
      for (let dr = -1; dr <= 1; dr++) {
        for (let c = 0; c < GRID_SIZE; c++) addCell(ar + dr, c);
      }
      for (let dc = -1; dc <= 1; dc++) {
        for (let r = 0; r < GRID_SIZE; r++) addCell(r, ac + dc);
      }
      this._spawnBeam('h', ar, '#FFD470');
      this._spawnBeam('v', ac, '#FFD470');
      this.audio.playBomb(ac);
      this.audio.playLineBlast(ac);
      this._addJuice(ar, ac, 15, 65, '#FFE08A', 'CROSS BLAST!');
    } else {
      for (let k = 0; k < GRID_SIZE; k++) {
        addCell(ar, k);
        addCell(k, ac);
      }
      this._spawnBeam('h', ar, '#FFE28A');
      this._spawnBeam('v', ac, '#FFE28A');
      this.audio.playLineBlast(ac);
      this._addJuice(ar, ac, 12, 50, '#FFE8A3', 'STAR CROSS!');
    }

    const specMeta = {
      bombs: (a.special === 'bomb' ? 1 : 0) + (b.special === 'bomb' ? 1 : 0),
      rainbows: (a.special === 'rainbow' ? 1 : 0) + (b.special === 'rainbow' ? 1 : 0),
      lines: ((a.special === 'lineH' || a.special === 'lineV') ? 1 : 0) + ((b.special === 'lineH' || b.special === 'lineV') ? 1 : 0),
      isDualSpecial: a.special !== 'none' && b.special !== 'none'
    };
    this._applyRadialRecoil(ar, ac, 1.35);
    this._beginClearAnimation(toClear, [], ar, ac, true, specMeta);
  }

  _findMatchGroups() {
    const hRuns = [];
    const vRuns = [];

    for (let r = 0; r < GRID_SIZE; r++) {
      let c = 0;
      while (c < GRID_SIZE) {
        const t = this.grid[r][c];
        if (!t || t.special === 'rainbow') { c++; continue; }
        let end = c + 1;
        while (
          end < GRID_SIZE &&
          this.grid[r][end] &&
          this.grid[r][end].special !== 'rainbow' &&
          this.grid[r][end].type === t.type
        ) {
          end++;
        }
        if (end - c >= 3) {
          const cells = [];
          for (let k = c; k < end; k++) cells.push({ r, c: k });
          hRuns.push({ type: t.type, dir: 'h', cells });
        }
        c = end;
      }
    }

    for (let c = 0; c < GRID_SIZE; c++) {
      let r = 0;
      while (r < GRID_SIZE) {
        const t = this.grid[r][c];
        if (!t || t.special === 'rainbow') { r++; continue; }
        let end = r + 1;
        while (
          end < GRID_SIZE &&
          this.grid[end][c] &&
          this.grid[end][c].special !== 'rainbow' &&
          this.grid[end][c].type === t.type
        ) {
          end++;
        }
        if (end - r >= 3) {
          const cells = [];
          for (let k = r; k < end; k++) cells.push({ r: k, c });
          vRuns.push({ type: t.type, dir: 'v', cells });
        }
        r = end;
      }
    }

    const allRuns = [...hRuns, ...vRuns];
    const used = new Array(allRuns.length).fill(false);
    const groups = [];

    for (let i = 0; i < allRuns.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const cluster = [allRuns[i]];
      const cellSet = new Set(allRuns[i].cells.map((p) => `${p.r},${p.c}`));

      let changed = true;
      while (changed) {
        changed = false;
        for (let j = 0; j < allRuns.length; j++) {
          if (used[j] || allRuns[j].type !== allRuns[i].type) continue;
          const overlaps = allRuns[j].cells.some((p) => cellSet.has(`${p.r},${p.c}`));
          if (overlaps) {
            used[j] = true;
            cluster.push(allRuns[j]);
            allRuns[j].cells.forEach((p) => cellSet.add(`${p.r},${p.c}`));
            changed = true;
          }
        }
      }

      const cells = Array.from(cellSet).map((s) => {
        const [r, c] = s.split(',').map(Number);
        return { r, c };
      });
      const hasH = cluster.some((x) => x.dir === 'h');
      const hasV = cluster.some((x) => x.dir === 'v');
      const maxLen = Math.max(...cluster.map((x) => x.cells.length));
      const primaryDir = cluster[0].dir;

      groups.push({ type: allRuns[i].type, cells, hasH, hasV, maxLen, primaryDir });
    }

    return groups;
  }

  _resolveMatches(groups, swapPosA = null, swapPosB = null) {
    this.combo++;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;

    const toClear = new Set();
    const specialsToSpawn = [];
    let totalMatched = 0;
    let avgR = 0;
    let avgC = 0;

    for (const g of groups) {
      totalMatched += g.cells.length;
      for (const p of g.cells) {
        toClear.add(`${p.r},${p.c}`);
        avgR += p.r;
        avgC += p.c;
      }

      let anchor = g.cells[Math.floor(g.cells.length / 2)];
      for (const sp of [swapPosA, swapPosB]) {
        if (sp && g.cells.some((p) => p.r === sp.r && p.c === sp.c)) {
          anchor = sp;
          break;
        }
      }

      if (g.maxLen >= 5) {
        specialsToSpawn.push({ r: anchor.r, c: anchor.c, type: g.type, special: 'rainbow' });
      } else if (g.hasH && g.hasV && g.cells.length >= 5) {
        specialsToSpawn.push({ r: anchor.r, c: anchor.c, type: g.type, special: 'bomb' });
      } else if (g.maxLen === 4) {
        const dir = g.primaryDir === 'h' ? 'lineV' : 'lineH';
        specialsToSpawn.push({ r: anchor.r, c: anchor.c, type: g.type, special: dir });
      }
    }

    // Chain-combo reward: spawn a bonus special tile on 3x / 5x cascades for extra fireworks
    if (specialsToSpawn.length === 0 && (this.combo === 3 || this.combo === 5) && groups.length > 0) {
      const topG = groups[0];
      const anchor = topG.cells[Math.floor(topG.cells.length / 2)];
      const bonusSpecial = this.combo >= 5 ? 'bomb' : (topG.primaryDir === 'h' ? 'lineV' : 'lineH');
      specialsToSpawn.push({ r: anchor.r, c: anchor.c, type: topG.type, special: bonusSpecial });
    }

    avgR /= Math.max(1, totalMatched);
    avgC /= Math.max(1, totalMatched);

    const expanded = new Set(toClear);
    const processedSpecials = new Set();
    let queue = Array.from(toClear);
    let bombsTriggered = 0;
    let rainbowsTriggered = 0;
    let linesTriggered = 0;

    while (queue.length > 0) {
      const k = queue.shift();
      if (processedSpecials.has(k)) continue;
      const [r, c] = k.split(',').map(Number);
      const tile = this.grid[r]?.[c];
      if (!tile || tile.special === 'none') continue;
      processedSpecials.add(k);

      const addNext = (nr, nc) => {
        if (nr < 0 || nr >= GRID_SIZE || nc < 0 || nc >= GRID_SIZE || !this.grid[nr][nc]) return;
        const nk = `${nr},${nc}`;
        if (!expanded.has(nk)) {
          expanded.add(nk);
          queue.push(nk);
        }
      };

      if (tile.special === 'lineH') {
        linesTriggered++;
        this._spawnBeam('h', r, TILE_META[tile.type]?.light || '#FFE28A');
        this.audio.playLineBlast(c);
        for (let cc = 0; cc < GRID_SIZE; cc++) addNext(r, cc);
      } else if (tile.special === 'lineV') {
        linesTriggered++;
        this._spawnBeam('v', c, TILE_META[tile.type]?.light || '#FFE28A');
        this.audio.playLineBlast(c);
        for (let rr = 0; rr < GRID_SIZE; rr++) addNext(rr, c);
      } else if (tile.special === 'bomb') {
        bombsTriggered++;
        this.audio.playBomb(c);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) addNext(r + dr, c + dc);
        }
      } else if (tile.special === 'rainbow') {
        rainbowsTriggered++;
        this.audio.playRainbow();
        const randType = this._randomActiveType();
        for (let rr = 0; rr < GRID_SIZE; rr++) {
          for (let cc = 0; cc < GRID_SIZE; cc++) {
            if (this.grid[rr][cc]?.type === randType) addNext(rr, cc);
          }
        }
      }
    }

    // Clear adjacent Honey Jam locks
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const k of expanded) {
      const [r, c] = k.split(',').map(Number);
      for (const [dr, dc] of dirs) {
        const nr = r + dr, nc = c + dc;
        const adj = this.grid[nr]?.[nc];
        if (adj && adj.jammed) {
          adj.jammed = false;
          adj.scaleX = 1.25;
          adj.scaleY = 0.78;
          this._spawnParticles(nr, nc, '#F5A623', 8);
        }
      }
    }

    this.audio.playMatch(this.combo, totalMatched, avgC);

    const specialBoost = (bombsTriggered + rainbowsTriggered + linesTriggered) * 2.8;
    const shake = Math.min(19, (totalMatched - 2) * 2.3 + (this.combo - 1) * 3.1 + specialBoost);
    const hitstop = (totalMatched >= 4 || this.combo >= 2 || specialBoost > 0)
      ? Math.min(92, 34 + this.combo * 12 + specialBoost * 4)
      : 16;
    let shout = '';
    if (this.combo >= 6) shout = `LEGENDARY x${this.combo}!`;
    else if (this.combo === 5) shout = `UNSTOPPABLE x5!`;
    else if (this.combo === 4) shout = `MEGA x4!`;
    else if (this.combo === 3) shout = `SUPER x3!`;
    else if (this.combo === 2) shout = `COMBO x2!`;
    else if (totalMatched >= 5) shout = 'BRILLIANT!';
    else if (totalMatched === 4) shout = 'SWEET!';

    this._applyRadialRecoil(avgR, avgC, Math.min(1.5, 0.55 + this.combo * 0.18 + specialBoost * 0.12));
    this._addJuice(avgR, avgC, shake, hitstop, '#FFF5CC', shout);
    this._beginClearAnimation(expanded, specialsToSpawn, avgR, avgC, false, {
      bombs: bombsTriggered,
      rainbows: rainbowsTriggered,
      lines: linesTriggered,
      isDualSpecial: false
    });
  }

  _beginClearAnimation(cellKeys, specialsToSpawn, centerR, centerC, isSpecialCombo, specMeta = {}) {
    const count = cellKeys.size;
    const feverMult = this.feverActive ? 2 : 1;
    const basePts = count * 48 + Math.max(0, count - 3) * 40;
    const earned = Math.round(basePts * (1 + (this.combo - 1) * 0.48) * feverMult);
    this.score += earned;

    let feverJustStarted = false;
    if (!this.feverActive) {
      this.fever = Math.min(100, this.fever + count * 5.2 + (this.combo - 1) * 12);
      if (this.fever >= 100) {
        this.feverActive = true;
        feverJustStarted = true;
        this.feverEndAt = performance.now() + this.feverDurationMs;
        this.audio.playFeverStart?.();
        this.triggerCelebrationBurst(18);
        this._spawnFloater(GRID_SIZE / 2 - 0.5, GRID_SIZE / 2 - 0.5, 'FEVER 2X!', '#E07A16', 1.38);
      }
    }

    this._spawnFloater(centerR, centerC, `+${earned}`, count >= 5 || this.combo >= 3 ? '#C84B1C' : '#5C3422', count >= 5 ? 1.22 : 1.0);

    if (this.mode === 'pvp' || this.mode === 'ai_pvp') {
      const feverPushBonus = this.feverActive ? 1.25 : 1.0;
      const rawPush = (2.1 + Math.max(0, count - 3) * 1.45 + (this.combo - 1) * 2.4 + (isSpecialCombo ? 4.2 : 0)) * feverPushBonus;
      const amount = Math.min(16, Math.round(rawPush * 10) / 10);
      this.hooks.onMomentumPush?.({
        amount,
        combo: this.combo,
        count,
        isSpecialCombo
      });

      if (this.combo >= 2 || count >= 4 || isSpecialCombo) {
        const power = Math.min(5, Math.max(1, Math.floor((count - 2) / 2) + (this.combo - 1)));
        const label = this.combo >= 3 ? `COMBO x${this.combo}` : (isSpecialCombo ? 'SUPER BLAST' : `${count}連消`);
        this.audio.playAttackSend();
        this.hooks.onAttackSend?.({ power, label, combo: this.combo, count, isSpecialCombo });
      }
    }

    this.hooks.onScore?.({
      score: this.score,
      earned,
      combo: this.combo,
      maxCombo: this.maxCombo,
      fever: this.fever,
      feverActive: this.feverActive
    });

    if (feverJustStarted) {
      this.hooks.onFeverStart?.();
    }

    this.hooks.onMatchEvent?.({
      count,
      earned,
      combo: this.combo,
      score: this.score,
      bombs: specMeta.bombs || 0,
      rainbows: specMeta.rainbows || 0,
      lines: specMeta.lines || 0,
      isSpecialCombo: !!(specMeta.isDualSpecial || (isSpecialCombo && (specMeta.bombs || specMeta.lines || specMeta.rainbows >= 2))),
      specialsCreated: specialsToSpawn.map((s) => s.special)
    });

    const cells = [];
    for (const k of cellKeys) {
      const [r, c] = k.split(',').map(Number);
      const t = this.grid[r]?.[c];
      if (!t) continue;
      cells.push({ r, c, tile: t });
      const meta = TILE_META[t.type] || TILE_META[0];
      this._spawnParticles(r, c, meta.color, count >= 5 || this.combo >= 3 ? 12 : 8);
      this._spawnRing(r, c, meta.light, count >= 4 || this.combo >= 2 ? 1.38 : 1.0);
      if (count >= 5 || this.combo >= 3) {
        this._spawnRing(r, c, '#FFF3B0', 1.68);
      }
    }

    this.clearAnim = { cells, specialsToSpawn, t: 0, dur: 0.19 };
  }

  _finishClearAndDrop() {
    const { cells, specialsToSpawn } = this.clearAnim;
    this.clearAnim = null;

    const spawnMap = new Map();
    for (const sp of specialsToSpawn) {
      spawnMap.set(`${sp.r},${sp.c}`, sp);
    }

    for (const item of cells) {
      const k = `${item.r},${item.c}`;
      if (spawnMap.has(k)) {
        const sp = spawnMap.get(k);
        const nt = this._makeTile(sp.r, sp.c, sp.type, sp.special, 0);
        nt.scaleX = 1.42;
        nt.scaleY = 0.68;
        this.grid[sp.r][sp.c] = nt;
      } else {
        this.grid[item.r][item.c] = null;
      }
    }

    let anyMoved = false;
    for (let c = 0; c < GRID_SIZE; c++) {
      let writeR = GRID_SIZE - 1;
      for (let r = GRID_SIZE - 1; r >= 0; r--) {
        const t = this.grid[r][c];
        if (t) {
          if (r !== writeR) {
            this.grid[writeR][c] = t;
            this.grid[r][c] = null;
            t.r = writeR;
            t.falling = true;
            anyMoved = true;
          }
          writeR--;
        }
      }
      let spawnIdx = 1;
      for (let r = writeR; r >= 0; r--) {
        const type = this._pickRefillType(r, c);
        const nt = this._makeTile(r, c, type, 'none', (writeR - r) + 1.4 + spawnIdx * 0.42);
        nt.y = -spawnIdx * 1.05;
        nt.falling = true;
        this.grid[r][c] = nt;
        spawnIdx++;
        anyMoved = true;
      }
    }

    this.fallActive = anyMoved;
    this.pendingResolve = true;
    this._emitSync();
  }

  receiveAttack(power = 1, label = 'ATTACK') {
    if (!this.running) return;
    this.audio.playAttackReceive();
    this.shakeMag = Math.max(this.shakeMag, 8 + power * 2);
    this.flashColor = '#FFD480';
    this.flashAlpha = 0.34;

    const candidates = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (t && !t.jammed && t.special === 'none') {
          candidates.push(t);
        }
      }
    }

    const jamCount = Math.min(power, candidates.length);
    for (let i = 0; i < jamCount; i++) {
      const idx = Math.floor(Math.random() * candidates.length);
      const t = candidates.splice(idx, 1)[0];
      t.jammed = true;
      t.scaleX = 1.3;
      t.scaleY = 0.72;
      this._spawnRing(t.r, t.c, '#F5A623', 1.15);
      this._spawnParticles(t.r, t.c, '#F5A623', 7);
    }

    this._spawnFloater(GRID_SIZE / 2 - 0.5, 1.2, `蜂蜜干擾 x${jamCount}!`, '#B85412', 1.12);
    this._emitSync();
  }

  _findAnyValidMove() {
    let bestMove = null;
    let bestScore = -1;
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const a = this.grid[r][c];
        if (!a || a.jammed) continue;
        const neighbors = [[r, c + 1], [r + 1, c]];
        for (const [nr, nc] of neighbors) {
          if (nr >= GRID_SIZE || nc >= GRID_SIZE) continue;
          const b = this.grid[nr][nc];
          if (!b || b.jammed) continue;
          if (a.special === 'rainbow' || b.special === 'rainbow') {
            return [{ r, c }, { r: nr, c: nc }];
          }
          if (a.special !== 'none' && b.special !== 'none') {
            if (90 > bestScore) {
              bestScore = 90;
              bestMove = [{ r, c }, { r: nr, c: nc }];
            }
            continue;
          }
          this.grid[r][c] = b;
          this.grid[nr][nc] = a;
          const s1 = this._quickMatchScoreAt(r, c);
          const s2 = this._quickMatchScoreAt(nr, nc);
          this.grid[r][c] = a;
          this.grid[nr][nc] = b;
          const total = s1 + s2 + (s1 > 0 && s2 > 0 ? 12 : 0);
          if (total > 0 && total > bestScore) {
            bestScore = total;
            bestMove = [{ r, c }, { r: nr, c: nc }];
          }
        }
      }
    }
    return bestMove;
  }

  _quickMatchScoreAt(r, c) {
    const t = this.grid[r][c];
    if (!t || t.special === 'rainbow') return 0;
    let h = 1;
    for (let cc = c - 1; cc >= 0 && this.grid[r][cc]?.type === t.type && this.grid[r][cc]?.special !== 'rainbow'; cc--) h++;
    for (let cc = c + 1; cc < GRID_SIZE && this.grid[r][cc]?.type === t.type && this.grid[r][cc]?.special !== 'rainbow'; cc++) h++;

    let v = 1;
    for (let rr = r - 1; rr >= 0 && this.grid[rr][c]?.type === t.type && this.grid[rr][c]?.special !== 'rainbow'; rr--) v++;
    for (let rr = r + 1; rr < GRID_SIZE && this.grid[rr][c]?.type === t.type && this.grid[rr][c]?.special !== 'rainbow'; rr++) v++;

    let sc = 0;
    if (h >= 3) sc += h === 3 ? 3 : (h === 4 ? 14 : 30);
    if (v >= 3) sc += v === 3 ? 3 : (v === 4 ? 14 : 30);
    if (h >= 3 && v >= 3) sc += 20;
    return sc;
  }

  _hasQuickMatchAt(r, c) {
    const t = this.grid[r][c];
    if (!t || t.special === 'rainbow') return false;
    let h = 1;
    for (let cc = c - 1; cc >= 0 && this.grid[r][cc]?.type === t.type && this.grid[r][cc]?.special !== 'rainbow'; cc--) h++;
    for (let cc = c + 1; cc < GRID_SIZE && this.grid[r][cc]?.type === t.type && this.grid[r][cc]?.special !== 'rainbow'; cc++) h++;
    if (h >= 3) return true;

    let v = 1;
    for (let rr = r - 1; rr >= 0 && this.grid[rr][c]?.type === t.type && this.grid[rr][c]?.special !== 'rainbow'; rr--) v++;
    for (let rr = r + 1; rr < GRID_SIZE && this.grid[rr][c]?.type === t.type && this.grid[rr][c]?.special !== 'rainbow'; rr++) v++;
    return v >= 3;
  }

  _shuffleBoard(announce = true) {
    const tiles = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        if (this.grid[r][c]) tiles.push(this.grid[r][c]);
      }
    }
    for (let attempt = 0; attempt < 12; attempt++) {
      for (let i = tiles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = tiles[i].type;
        tiles[i].type = tiles[j].type;
        tiles[j].type = tmp;
      }
      if (this._findMatchGroups().length === 0 && this._findAnyValidMove()) break;
    }
    for (const t of tiles) {
      t.scaleX = 1.25;
      t.scaleY = 0.78;
    }
    if (announce) {
      this._spawnFloater(GRID_SIZE / 2 - 0.5, GRID_SIZE / 2 - 0.5, '果凍重排!', '#5C3422', 1.15);
    }
  }

  _applyRadialRecoil(centerR, centerC, strength = 0.8) {
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (!t || t.falling) continue;
        const dr = r - centerR;
        const dc = c - centerC;
        const dist = Math.hypot(dr, dc);
        if (dist > 0.2 && dist <= 2.6) {
          const falloff = (1 - dist / 2.7) * strength;
          t.vScaleX += falloff * 3.8;
          t.vScaleY -= falloff * 3.2;
          t.vRot += (dc >= 0 ? 1 : -1) * falloff * 1.9;
        }
      }
    }
  }

  triggerCelebrationBurst(count = 24) {
    const colors = ['#F5A623', '#FFE08A', '#E84A5F', '#6DBE45', '#3898E8', '#FFF6D6'];
    const scaleFactor = this.viewSize / 560;
    for (let i = 0; i < count; i++) {
      const cx = this.boardOriginX + (0.15 + Math.random() * 0.7) * (this.viewSize - this.boardOriginX * 2);
      const cy = this.boardOriginY + (0.18 + Math.random() * 0.35) * (this.viewSize - this.boardOriginY * 2);
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      const spd = (140 + Math.random() * 240) * scaleFactor;
      this.particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 70 * scaleFactor,
        size: (6 + Math.random() * 5) * scaleFactor,
        color: colors[i % colors.length],
        sparkle: i % 2 === 0,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.42
      });
    }
  }

  awardBonusPoints(points, label = '成就獎勵') {
    if (!points) return;
    this.score += points;
    this.vBoardScale += 0.28;
    this.triggerCelebrationBurst(26);
    this._spawnFloater(GRID_SIZE / 2 - 1.1, GRID_SIZE / 2 - 0.5, `+${points.toLocaleString()} ${label}`, '#C8640A', 1.24);
    this.hooks.onScore?.({
      score: this.score,
      earned: points,
      combo: this.combo,
      maxCombo: this.maxCombo,
      fever: this.fever,
      feverActive: this.feverActive
    });
  }

  _addJuice(r, c, shake, hitstopMs, flashColor, shoutText) {
    this.shakeMag = Math.max(this.shakeMag, shake);
    // Elastic camera punch zoom proportional to impact strength
    this.vBoardScale += Math.min(0.42, 0.08 + shake * 0.022);
    if (hitstopMs > 0) {
      this.hitstopUntil = Math.max(this.hitstopUntil, performance.now() + hitstopMs);
    }
    if (shake >= 5) {
      this.flashColor = flashColor;
      this.flashAlpha = Math.min(0.38, shake * 0.024);
    }
    if (shoutText) {
      this._spawnFloater(Math.max(1.2, r - 0.5), c, shoutText, '#D94826', 1.28);
    }
    // Subtle mobile haptic thump
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        if (shake >= 12) navigator.vibrate([18, 22, 28]);
        else if (shake >= 7) navigator.vibrate([16, 18, 16]);
        else navigator.vibrate(12);
      } catch {}
    }
  }

  _spawnParticles(r, c, color, count = 7) {
    const cx = this.boardOriginX + (c + 0.5) * this.cellSize;
    const cy = this.boardOriginY + (r + 0.5) * this.cellSize;
    const scaleFactor = this.viewSize / 560;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
      const spd = (110 + Math.random() * 210) * scaleFactor;
      const isSparkle = i % 3 === 0;
      this.particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 60 * scaleFactor,
        size: (isSparkle ? (5 + Math.random() * 4.5) : (4 + Math.random() * 5.5)) * scaleFactor,
        color: isSparkle ? '#FFF6C8' : color,
        sparkle: isSparkle,
        life: 0,
        maxLife: 0.36 + Math.random() * 0.28
      });
    }
  }

  _spawnRing(r, c, color, scale = 1.0) {
    const cx = this.boardOriginX + (c + 0.5) * this.cellSize;
    const cy = this.boardOriginY + (r + 0.5) * this.cellSize;
    this.rings.push({
      x: cx,
      y: cy,
      radius: this.cellSize * 0.2,
      maxRadius: this.cellSize * 1.05 * scale,
      color,
      life: 0,
      maxLife: 0.30
    });
  }

  _spawnBeam(dir, index, color) {
    this.beams.push({ dir, index, color, life: 0, maxLife: 0.28 });
  }

  _spawnFloater(r, c, text, color, scale = 1.0) {
    const cx = this.boardOriginX + (c + 0.5) * this.cellSize;
    const cy = this.boardOriginY + (r + 0.5) * this.cellSize;
    const marginX = Math.max(54, this.viewSize * 0.16);
    this.floaters.push({
      x: Math.max(marginX, Math.min(this.viewSize - marginX, cx)),
      y: Math.max(36, Math.min(this.viewSize - 26, cy)),
      text,
      color,
      scale: scale * Math.max(0.75, Math.min(1.05, this.viewSize / 520)),
      life: 0,
      maxLife: 0.85
    });
  }

  _emitSync() {
    if (!this.hooks.onBoardSync) return;
    const compact = [];
    let jamCount = 0;
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (!t) compact.push(-1);
        else {
          if (t.jammed) jamCount++;
          compact.push(t.jammed ? (t.type + 10) : t.type);
        }
      }
    }
    this.hooks.onBoardSync({
      score: this.score,
      combo: this.combo,
      hp: this.hp,
      jamCount,
      board: compact
    });
  }

  // ---- Main 60fps Update & Render Loop ----

  update(dt, now) {
    const clampedDt = Math.min(0.05, dt);

    if (this.feverActive) {
      const left = this.feverEndAt - now;
      if (left <= 0) {
        this.feverActive = false;
        this.fever = 0;
        this.hooks.onScore?.({ score: this.score, combo: this.combo, maxCombo: this.maxCombo, fever: 0, feverActive: false });
      } else {
        this.fever = Math.max(0, (left / this.feverDurationMs) * 100);
        this.hooks.onFeverChange?.(this.fever, true);
      }
    }

    if (now < this.hitstopUntil) {
      this.shakeX = (Math.random() - 0.5) * this.shakeMag * 1.4;
      this.shakeY = (Math.random() - 0.5) * this.shakeMag * 1.4;
      return;
    }

    if (this.shakeMag > 0.15) {
      this.shakeX = (Math.random() - 0.5) * 2 * this.shakeMag;
      this.shakeY = (Math.random() - 0.5) * 2 * this.shakeMag;
      this.shakeMag *= Math.pow(0.0018, clampedDt);
    } else {
      this.shakeMag = 0;
      this.shakeX = 0;
      this.shakeY = 0;
    }

    if (this.flashAlpha > 0.005) {
      this.flashAlpha *= Math.pow(0.002, clampedDt);
    } else {
      this.flashAlpha = 0;
    }

    // Spring-back board zoom punch
    const bsAcc = (1 - this.boardScale) * 280 - this.vBoardScale * 18;
    this.vBoardScale += bsAcc * clampedDt;
    this.boardScale = Math.max(0.96, Math.min(1.06, this.boardScale + this.vBoardScale * clampedDt));

    if (this.swapAnim) {
      const s = this.swapAnim;
      s.t += clampedDt;
      const p = Math.min(1, s.t / s.dur);
      const ease = 1 - Math.pow(1 - p, 3);
      if (!s.reverting) {
        s.a.x = s.c1 + (s.c2 - s.c1) * ease;
        s.a.y = s.r1 + (s.r2 - s.r1) * ease;
        s.b.x = s.c2 + (s.c1 - s.c2) * ease;
        s.b.y = s.r2 + (s.r1 - s.r2) * ease;
        if (p >= 1) {
          const valid = this._commitSwapLogic(s.r1, s.c1, s.r2, s.c2);
          if (valid) {
            this.swapAnim = null;
          } else {
            s.reverting = true;
            s.t = 0;
          }
        }
      } else {
        s.a.x = s.c2 + (s.c1 - s.c2) * ease;
        s.a.y = s.r2 + (s.r1 - s.r2) * ease;
        s.b.x = s.c1 + (s.c2 - s.c1) * ease;
        s.b.y = s.r1 + (s.r2 - s.r1) * ease;
        if (p >= 1) {
          s.a.x = s.c1; s.a.y = s.r1;
          s.b.x = s.c2; s.b.y = s.r2;
          this.swapAnim = null;
        }
      }
    }

    if (this.clearAnim) {
      this.clearAnim.t += clampedDt;
      const p = Math.min(1, this.clearAnim.t / this.clearAnim.dur);
      for (const item of this.clearAnim.cells) {
        const t = item.tile;
        if (p < 0.35) {
          const k = p / 0.35;
          t.scaleX = 1 + 0.28 * k;
          t.scaleY = 1 + 0.28 * k;
          t.alpha = 1;
        } else {
          const k = (p - 0.35) / 0.65;
          t.scaleX = 1.28 * (1 - k);
          t.scaleY = 1.28 * (1 - k);
          t.alpha = 1 - k;
        }
      }
      if (p >= 1) {
        this._finishClearAndDrop();
      }
    }

    let stillFalling = false;
    let landedThisFrame = 0;
    let landedColSum = 0;

    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (!t) continue;

        if (t.falling) {
          t.vy += 38 * clampedDt;
          t.y += t.vy * clampedDt;
          const stretch = Math.min(0.16, t.vy * 0.011);
          t.scaleX = 1 - stretch * 0.7;
          t.scaleY = 1 + stretch;

          if (t.y >= t.r) {
            const impactV = t.vy;
            t.y = t.r;
            t.vy = 0;
            t.falling = false;
            const sq = Math.min(0.32, 0.14 + impactV * 0.012);
            t.scaleX = 1 + sq;
            t.scaleY = 1 - sq * 0.85;
            t.vScaleX = 0;
            t.vScaleY = 0;
            landedThisFrame++;
            landedColSum += c;
          } else {
            stillFalling = true;
          }
        } else if (!this.clearAnim || !this.clearAnim.cells.some((x) => x.tile === t)) {
          const k = 260;
          const damp = 14;
          const ax = (1 - t.scaleX) * k - t.vScaleX * damp;
          const ay = (1 - t.scaleY) * k - t.vScaleY * damp;
          t.vScaleX += ax * clampedDt;
          t.vScaleY += ay * clampedDt;
          t.scaleX += t.vScaleX * clampedDt;
          t.scaleY += t.vScaleY * clampedDt;

          const ar = (0 - t.rot) * 220 - t.vRot * 12;
          t.vRot += ar * clampedDt;
          t.rot += t.vRot * clampedDt;
        }
      }
    }

    if (landedThisFrame > 0 && this.running) {
      this.audio.playLand(Math.min(1, 0.3 + landedThisFrame * 0.1), landedColSum / landedThisFrame);
    }

    if (this.fallActive && !stillFalling) {
      this.fallActive = false;
      if (this.pendingResolve) {
        this.pendingResolve = false;
        const nextGroups = this._findMatchGroups();
        if (nextGroups.length > 0) {
          this._resolveMatches(nextGroups);
        } else {
          this.combo = 0;
          if (!this._findAnyValidMove()) {
            this._shuffleBoard(true);
          }
          this._emitSync();
        }
      }
    }

    if (this.running && !this.locked && !this.swapAnim && !this.clearAnim && !this.fallActive) {
      if (!this.hintPair && now - this.lastActionAt > 3200) {
        this.hintPair = this._findAnyValidMove();
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += clampedDt;
      p.vy += 420 * clampedDt;
      p.x += p.vx * clampedDt;
      p.y += p.vy * clampedDt;
      if (p.life >= p.maxLife) this.particles.splice(i, 1);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const rg = this.rings[i];
      rg.life += clampedDt;
      if (rg.life >= rg.maxLife) this.rings.splice(i, 1);
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const bm = this.beams[i];
      bm.life += clampedDt;
      if (bm.life >= bm.maxLife) this.beams.splice(i, 1);
    }
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const fl = this.floaters[i];
      fl.life += clampedDt;
      fl.y -= 38 * clampedDt;
      if (fl.life >= fl.maxLife) this.floaters.splice(i, 1);
    }
  }

  render(now) {
    const ctx = this.ctx;
    const S = this.viewSize;
    ctx.clearRect(0, 0, S, S);

    ctx.save();
    if (Math.abs(this.boardScale - 1) > 0.0005) {
      ctx.translate(S * 0.5 + this.shakeX, S * 0.5 + this.shakeY);
      ctx.scale(this.boardScale, this.boardScale);
      ctx.translate(-S * 0.5, -S * 0.5);
    } else {
      ctx.translate(this.shakeX, this.shakeY);
    }

    const cs = this.cellSize;
    const radius = Math.max(7, Math.round(cs * 0.19));

    // Warm cream-checkerboard tray cells
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const x = this.boardOriginX + c * cs;
        const y = this.boardOriginY + r * cs;
        const even = (r + c) % 2 === 0;
        ctx.fillStyle = this.feverActive
          ? (even ? 'rgba(255, 246, 212, 0.94)' : 'rgba(252, 232, 178, 0.90)')
          : (even ? 'rgba(255, 250, 238, 0.94)' : 'rgba(246, 232, 206, 0.90)');
        this._roundRect(ctx, x + 2, y + 2, cs - 4, cs - 4, radius);
        ctx.fill();
      }
    }

    if (this.hoverCell && this.running && !this.locked) {
      const x = this.boardOriginX + this.hoverCell.c * cs;
      const y = this.boardOriginY + this.hoverCell.r * cs;
      ctx.fillStyle = 'rgba(255, 209, 102, 0.25)';
      this._roundRect(ctx, x + 2, y + 2, cs - 4, cs - 4, radius);
      ctx.fill();
    }

    if (this.selected) {
      const x = this.boardOriginX + this.selected.c * cs;
      const y = this.boardOriginY + this.selected.r * cs;
      ctx.save();
      ctx.strokeStyle = '#E06D2B';
      ctx.lineWidth = Math.max(2.5, cs * 0.06);
      ctx.fillStyle = 'rgba(255, 224, 138, 0.44)';
      this._roundRect(ctx, x + 2.5, y + 2.5, cs - 5, cs - 5, radius);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (this.hintPair) {
      const a = 0.26 + 0.22 * Math.sin(now * 0.0085);
      ctx.fillStyle = `rgba(245, 166, 35, ${a})`;
      for (const hp of this.hintPair) {
        const x = this.boardOriginX + hp.c * cs;
        const y = this.boardOriginY + hp.r * cs;
        this._roundRect(ctx, x + 2.5, y + 2.5, cs - 5, cs - 5, radius);
        ctx.fill();
      }
    }

    ctx.save();
    this._roundRect(ctx, this.boardOriginX - 4, this.boardOriginY - 4, cs * GRID_SIZE + 8, cs * GRID_SIZE + 8, 16);
    ctx.clip();

    // Draw non-dragged tiles first, then dragged tile on top
    let topTile = null;
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (!t) continue;
        if (this.dragStart && this.dragStart.r === r && this.dragStart.c === c) {
          topTile = t;
          continue;
        }
        this._drawTile(ctx, t, now, false);
      }
    }
    if (topTile) {
      this._drawTile(ctx, topTile, now, true);
    }

    for (const bm of this.beams) {
      const p = bm.life / bm.maxLife;
      const alpha = 1 - p;
      const thickness = cs * (0.68 * (1 - p * 0.55));
      ctx.save();
      ctx.globalAlpha = alpha * 0.9;
      ctx.fillStyle = bm.color;
      if (bm.dir === 'h') {
        const cy = this.boardOriginY + (bm.index + 0.5) * cs;
        ctx.fillRect(this.boardOriginX, cy - thickness / 2, cs * GRID_SIZE, thickness);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(this.boardOriginX, cy - thickness * 0.22, cs * GRID_SIZE, thickness * 0.44);
      } else {
        const cx = this.boardOriginX + (bm.index + 0.5) * cs;
        ctx.fillRect(cx - thickness / 2, this.boardOriginY, thickness, cs * GRID_SIZE);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(cx - thickness * 0.22, this.boardOriginY, thickness * 0.44, cs * GRID_SIZE);
      }
      ctx.restore();
    }

    ctx.restore();

    for (const rg of this.rings) {
      const p = rg.life / rg.maxLife;
      const ease = 1 - Math.pow(1 - p, 2.5);
      const rad = rg.radius + (rg.maxRadius - rg.radius) * ease;
      ctx.save();
      ctx.globalAlpha = (1 - p) * 0.85;
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = Math.max(1.5, 5.5 * (1 - p));
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const pt of this.particles) {
      const p = pt.life / pt.maxLife;
      const alpha = 1 - p;
      const sz = pt.size * (1 - p * 0.5);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(pt.x, pt.y);
      if (pt.sparkle) {
        ctx.fillStyle = pt.color;
        ctx.strokeStyle = '#B8721E';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const ang = (k * Math.PI) / 2;
          ctx.lineTo(Math.cos(ang) * sz * 1.4, Math.sin(ang) * sz * 1.4);
          ctx.lineTo(Math.cos(ang + Math.PI / 4) * sz * 0.45, Math.sin(ang + Math.PI / 4) * sz * 0.45);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = pt.color;
        ctx.strokeStyle = '#5C3422';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, sz, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.beginPath();
        ctx.arc(-sz * 0.3, -sz * 0.3, sz * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (this.flashAlpha > 0) {
      ctx.save();
      ctx.globalAlpha = this.flashAlpha;
      ctx.fillStyle = this.flashColor;
      this._roundRect(ctx, 0, 0, S, S, 18);
      ctx.fill();
      ctx.restore();
    }

    for (const fl of this.floaters) {
      const p = fl.life / fl.maxLife;
      const pop = p < 0.18 ? (0.5 + (p / 0.18) * 0.65) : (p < 0.3 ? 1.15 - ((p - 0.18) / 0.12) * 0.15 : 1.0);
      const alpha = p > 0.72 ? (1 - (p - 0.72) / 0.28) : 1;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.translate(fl.x, fl.y);
      ctx.scale(fl.scale * pop, fl.scale * pop);
      ctx.font = '800 22px "Fredoka", "Noto Sans TC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#FFFDF7';
      ctx.strokeText(fl.text, 0, 0);
      ctx.fillStyle = fl.color;
      ctx.fillText(fl.text, 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawTile(ctx, t, now, isDragged) {
    const cs = this.cellSize;
    let cx = this.boardOriginX + (t.x + 0.5) * cs;
    let cy = this.boardOriginY + (t.y + 0.5) * cs;
    let dragTilt = 0;

    if (isDragged) {
      cx += this.dragOffset.x;
      cy += this.dragOffset.y;
      dragTilt = (this.dragOffset.x / Math.max(1, cs)) * 0.35;
    }

    const breathAmp = this.feverActive ? 0.045 : 0.02;
    const breath = Math.sin(now * 0.0045 + t.wobblePhase) * breathAmp;
    const isSel = this.selected && this.selected.r === t.r && this.selected.c === t.c;
    const isHint = this.hintPair && this.hintPair.some((h) => h.r === t.r && h.c === t.c);
    const hintJump = isHint ? Math.abs(Math.sin(now * 0.007)) * (cs * 0.08) : 0;
    const selBoost = isDragged ? 1.12 : (isSel ? (1.07 + Math.sin(now * 0.012) * 0.04) : 1.0);

    const sx = t.scaleX * (1 + breath) * selBoost;
    const sy = t.scaleY * (1 - breath) * selBoost;
    const drawSize = cs * 0.90;

    ctx.save();
    ctx.globalAlpha = t.alpha;
    ctx.translate(cx, cy - hintJump);
    ctx.rotate(t.rot + dragTilt);
    ctx.scale(sx, sy);

    ctx.fillStyle = 'rgba(92, 52, 34, 0.14)';
    ctx.beginPath();
    ctx.ellipse(0, drawSize * 0.39 + hintJump * 0.5, drawSize * 0.34, drawSize * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();

    if (t.special === 'lineH' || t.special === 'lineV') {
      const pulse = 1 + Math.sin(now * 0.01) * 0.08;
      ctx.save();
      ctx.strokeStyle = '#F59E0B';
      ctx.fillStyle = 'rgba(255, 232, 138, 0.55)';
      ctx.lineWidth = Math.max(2, cs * 0.045);
      if (t.special === 'lineH') {
        this._roundRect(ctx, -drawSize * 0.52 * pulse, -drawSize * 0.18, drawSize * 1.04 * pulse, drawSize * 0.36, 9);
      } else {
        this._roundRect(ctx, -drawSize * 0.18, -drawSize * 0.52 * pulse, drawSize * 0.36, drawSize * 1.04 * pulse, 9);
      }
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    let img = null;
    if (t.special === 'rainbow') img = this.assets.rainbow;
    else if (t.special === 'bomb') img = this.assets.bomb;
    else img = this.assets.tiles[t.type];

    if (img && img.complete) {
      ctx.drawImage(img, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
    } else {
      ctx.fillStyle = TILE_META[t.type]?.color || '#E84A5F';
      ctx.beginPath();
      ctx.arc(0, 0, drawSize * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (t.special === 'lineH' || t.special === 'lineV') {
      ctx.fillStyle = '#FFFDF5';
      ctx.strokeStyle = '#5C3422';
      ctx.lineWidth = Math.max(1.6, cs * 0.032);
      const r = drawSize * 0.42;
      if (t.special === 'lineH') {
        this._drawArrow(ctx, -r, 0, Math.PI);
        this._drawArrow(ctx, r, 0, 0);
      } else {
        this._drawArrow(ctx, 0, -r, -Math.PI / 2);
        this._drawArrow(ctx, 0, r, Math.PI / 2);
      }
    }

    if (t.jammed && this.assets.honeyJam && this.assets.honeyJam.complete) {
      ctx.drawImage(this.assets.honeyJam, -drawSize * 0.54, -drawSize * 0.54, drawSize * 1.08, drawSize * 1.08);
    }

    ctx.restore();
  }

  _drawArrow(ctx, x, y, angle) {
    const s = Math.max(0.65, this.cellSize / 64);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(s, s);
    ctx.beginPath();
    ctx.moveTo(7, 0);
    ctx.lineTo(-4, -5.5);
    ctx.lineTo(-4, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}

export function renderMiniBoard(canvas, compactBoard) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const pad = Math.max(2, Math.round(w * 0.035));
  const cs = (Math.min(w, h) - pad * 2) / GRID_SIZE;

  ctx.fillStyle = '#F6E6C8';
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 64; i++) {
    const r = Math.floor(i / GRID_SIZE);
    const c = i % GRID_SIZE;
    const x = pad + c * cs;
    const y = pad + r * cs;
    ctx.fillStyle = (r + c) % 2 === 0 ? '#FFF9ED' : '#F1DFBE';
    ctx.fillRect(x + 0.5, y + 0.5, cs - 1, cs - 1);

    const val = compactBoard?.[i];
    if (val == null || val < 0) continue;
    const jammed = val >= 10;
    const type = jammed ? val - 10 : val;
    const meta = TILE_META[type];
    if (!meta) continue;

    ctx.fillStyle = meta.color;
    ctx.beginPath();
    ctx.arc(x + cs / 2, y + cs / 2, cs * 0.35, 0, Math.PI * 2);
    ctx.fill();

    if (jammed) {
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = Math.max(1.2, cs * 0.14);
      ctx.strokeRect(x + 1, y + 1, cs - 2, cs - 2);
    }
  }
}
