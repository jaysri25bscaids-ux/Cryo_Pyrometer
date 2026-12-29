(() => {
  'use strict';

  // Logical vault dimensions (scaled cleanly to any viewport)
  const WORLD_W = 1280;
  const WORLD_H = 720;
  // Clear single-screen playable floor framed by frozen walls & industrial machinery bays
  const ARENA = {
    x: 132,
    y: 118,
    w: 1016,
    h: 498,
    get right() { return this.x + this.w; },
    get bottom() { return this.y + this.h; },
    get cx() { return this.x + this.w * 0.5; },
    get cy() { return this.y + this.h * 0.5; },
  };
  const FLOOR_Y = ARENA.bottom - 26; // 590: solid steel vault floor top

  // Frozen platforms & metallic catwalks (one-way top collisions)
  const PLATFORMS = [
    { x: 184, y: 478, w: 224, h: 18, kind: 'frozen' },
    { x: 872, y: 478, w: 224, h: 18, kind: 'frozen' },
    { x: 492, y: 396, w: 296, h: 18, kind: 'frozen' },
    { x: 196, y: 304, w: 212, h: 18, kind: 'frozen' },
    { x: 872, y: 304, w: 212, h: 18, kind: 'frozen' },
    { x: 536, y: 222, w: 208, h: 16, kind: 'metal' },
  ];

  // Solid metallic storage containers (full 4-sided AABB collision)
  const CONTAINERS = [
    { x: 166, y: FLOOR_Y - 56, w: 86, h: 56, label: 'LN2-A', accent: '#38d6f5' },
    { x: 1028, y: FLOOR_Y - 56, w: 86, h: 56, label: 'LN2-B', accent: '#38d6f5' },
    { x: 598, y: FLOOR_Y - 48, w: 84, h: 48, label: 'CRYO', accent: '#ff9c3a' },
    { x: 222, y: 304 - 38, w: 54, h: 38, label: '04', accent: '#54e8ff' },
    { x: 1004, y: 304 - 38, w: 54, h: 38, label: '09', accent: '#54e8ff' },
  ];

  // Metallic support trusses anchoring platforms into floor and ceiling
  const SUPPORT_COLUMNS = [
    { x: 206, y1: 322, y2: FLOOR_Y, w: 12 },
    { x: 376, y1: 322, y2: FLOOR_Y, w: 12 },
    { x: 892, y1: 322, y2: FLOOR_Y, w: 12 },
    { x: 1062, y1: 322, y2: FLOOR_Y, w: 12 },
    { x: 514, y1: 414, y2: FLOOR_Y, w: 12 },
    { x: 754, y1: 414, y2: FLOOR_Y, w: 12 },
    { x: 558, y1: ARENA.y, y2: 222, w: 10 },
    { x: 712, y1: ARENA.y, y2: 222, w: 10 },
  ];
  const STORAGE_KEY = 'cryogenic_storage_vaults_best_v1';
  const SETTINGS_KEY = 'cryogenic_storage_vaults_settings_v1';

  const DIFFICULTY_PROFILES = {
    standard: { driftMult: 1.0, heatMult: 1.0, spawnMult: 1.0 },
    hard: { driftMult: 1.32, heatMult: 1.25, spawnMult: 0.84 },
    extreme: { driftMult: 1.65, heatMult: 1.5, spawnMult: 0.7 },
  };

  const CONFIG = {
    cycleDuration: 24, // seconds per cycle
    droneRadius: 19,
    droneAccel: 2100,
    droneAirAccel: 1450,
    droneGroundDrag: 9.5,
    droneAirDrag: 2.2,
    droneMaxSpeed: 335,
    gravity: 1320,
    jumpVelocity: -575,
    coyoteTime: 0.12,
    jumpBufferTime: 0.12,
    beamRange: 255,
    beamHalfAngle: 0.34, // radians
    beamCoolantDrain: 27, // per second
    coolantRegen: 13, // passive per second
    padCoolantRegen: 58, // while hovering on LN2 pad
    pulseCooldown: 7.0,
    pulseRadius: 235,
    pulseCost: 16,
    podRadius: 34,
    baseTempC: -196,
    thawTempC: 0,
    criticalThreshold: 0.72,
    ambientDriftBase: 0.008, // gentle ambient warming
    breachHeatRange: 300,
    maxBreachesBase: 3,
  };

  // Clamp helper
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const distSq = (ax, ay, bx, by) => {
    const dx = ax - bx;
    const dy = ay - by;
    return dx * dx + dy * dy;
  };
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const angleDiff = (a, b) => {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  // ---------------------------------------------------------------------------
  // Procedural Web Audio Synthesizer
  // ---------------------------------------------------------------------------
  class CryoAudio {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.volume = 1.0;
      this.beamGain = null;
      this.beamFilter = null;
      this.beamActive = false;
      this.lastAlertTime = 0;
    }

    unlock() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this._setupBeamLoop();
    }

    _setupBeamLoop() {
      if (!this.ctx) return;
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1850;
      filter.Q.value = 1.6;

      const gain = this.ctx.createGain();
      gain.gain.value = 0;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start();

      this.beamFilter = filter;
      this.beamGain = gain;
    }

    setMuted(muted) {
      this.muted = muted;
      if (this.muted && this.beamGain && this.ctx) {
        this.beamGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      }
    }

    setVolume(vol) {
      this.volume = clamp(vol, 0, 1);
      if (this.beamGain && this.ctx) {
        const target = !this.muted && this.beamActive ? 0.055 * this.volume : 0;
        this.beamGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
      }
    }

    updateBeam(active) {
      if (!this.ctx || !this.beamGain) return;
      const now = this.ctx.currentTime;
      const target = !this.muted && active ? 0.055 * this.volume : 0;
      this.beamGain.gain.setTargetAtTime(target, now, 0.045);
      if (active) {
        this.beamFilter.frequency.setTargetAtTime(1650 + Math.random() * 550, now, 0.08);
      }
      this.beamActive = active;
    }

    playTone({ freq = 440, endFreq = null, duration = 0.18, type = 'sine', volume = 0.08 }) {
      if (this.muted || this.volume <= 0 || !this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const scaledVol = Math.max(0.0002, volume * this.volume);

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(scaledVol, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    playSeal() {
      this.playTone({ freq: 587, endFreq: 880, duration: 0.16, type: 'triangle', volume: 0.09 });
      setTimeout(() => {
        this.playTone({ freq: 880, endFreq: 1318, duration: 0.2, type: 'sine', volume: 0.07 });
      }, 65);
    }

    playWispKill() {
      this.playTone({ freq: 920, endFreq: 310, duration: 0.14, type: 'sine', volume: 0.06 });
    }

    playPulse() {
      this.playTone({ freq: 260, endFreq: 55, duration: 0.45, type: 'sawtooth', volume: 0.08 });
      this.playTone({ freq: 740, endFreq: 180, duration: 0.42, type: 'triangle', volume: 0.06 });
    }

    playPickup() {
      this.playTone({ freq: 523, endFreq: 784, duration: 0.12, type: 'sine', volume: 0.08 });
      setTimeout(() => {
        this.playTone({ freq: 784, endFreq: 1046, duration: 0.16, type: 'triangle', volume: 0.07 });
      }, 70);
    }

    playCycleUp() {
      [440, 554, 659, 880].forEach((f, idx) => {
        setTimeout(() => {
          this.playTone({ freq: f, duration: 0.18, type: 'triangle', volume: 0.065 });
        }, idx * 75);
      });
    }

    playFootstep() {
      this.playTone({ freq: 155 + Math.random() * 45, endFreq: 95, duration: 0.045, type: 'triangle', volume: 0.022 });
    }

    playFilamentLaunch() {
      this.playTone({ freq: 380, endFreq: 920, duration: 0.12, type: 'triangle', volume: 0.065 });
      this.playTone({ freq: 620, endFreq: 1280, duration: 0.09, type: 'sine', volume: 0.04 });
    }

    playBumperBounce(bounceCount = 1) {
      const base = 660 + Math.min(bounceCount, 5) * 115;
      this.playTone({ freq: base, endFreq: base * 1.18, duration: 0.09, type: 'triangle', volume: 0.06 });
    }

    playKilnActivate() {
      this.playTone({ freq: 130, endFreq: 210, duration: 0.28, type: 'sawtooth', volume: 0.045 });
    }

    playStageComplete() {
      [523, 659, 784, 1046, 1318].forEach((f, idx) => {
        setTimeout(() => {
          this.playTone({ freq: f, duration: 0.28, type: 'triangle', volume: 0.075 });
        }, idx * 85);
      });
    }

    playPodCritical() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      if (now - this.lastAlertTime < 1.3) return;
      this.lastAlertTime = now;
      this.playTone({ freq: 640, endFreq: 520, duration: 0.18, type: 'square', volume: 0.032 });
    }

    playPodLost() {
      this.playTone({ freq: 220, endFreq: 58, duration: 0.6, type: 'sawtooth', volume: 0.11 });
      this.playTone({ freq: 140, endFreq: 42, duration: 0.65, type: 'square', volume: 0.06 });
    }
  }

  // ---------------------------------------------------------------------------
  // DOM References
  // ---------------------------------------------------------------------------
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  const ui = {
    hud: document.getElementById('hud'),
    hudCycle: document.getElementById('hudCycle'),
    hudScore: document.getElementById('hudScore'),
    hudPods: document.getElementById('hudPods'),
    hudCoolantText: document.getElementById('hudCoolantText'),
    hudCoolantBar: document.getElementById('hudCoolantBar'),
    hudTempText: document.getElementById('hudTempText'),
    hudTempBar: document.getElementById('hudTempBar'),
    hudPulseStatus: document.getElementById('hudPulseStatus'),
    btnMute: document.getElementById('btnMute'),
    muteIcon: document.getElementById('muteIcon'),
    btnPause: document.getElementById('btnPause'),
    titleOverlay: document.getElementById('titleOverlay'),
    howToPlayOverlay: document.getElementById('howToPlayOverlay'),
    settingsOverlay: document.getElementById('settingsOverlay'),
    titleBestScore: document.getElementById('titleBestScore'),
    pauseOverlay: document.getElementById('pauseOverlay'),
    stageCompleteOverlay: document.getElementById('stageCompleteOverlay'),
    stageCompleteEyebrow: document.getElementById('stageCompleteEyebrow'),
    stageCompleteTitle: document.getElementById('stageCompleteTitle'),
    stageCompleteSub: document.getElementById('stageCompleteSub'),
    scScore: document.getElementById('scScore'),
    scKilns: document.getElementById('scKilns'),
    btnNextStage: document.getElementById('btnNextStage'),
    btnStageMenu: document.getElementById('btnStageMenu'),
    gameOverOverlay: document.getElementById('gameOverOverlay'),
    btnStart: document.getElementById('btnStart'),
    btnHowToPlay: document.getElementById('btnHowToPlay'),
    btnSettings: document.getElementById('btnSettings'),
    btnHowToBack: document.getElementById('btnHowToBack'),
    btnHowToPlayStart: document.getElementById('btnHowToPlayStart'),
    btnSettingsBack: document.getElementById('btnSettingsBack'),
    btnSettingSfx: document.getElementById('btnSettingSfx'),
    inputVolume: document.getElementById('inputVolume'),
    volumeValue: document.getElementById('volumeValue'),
    btnSettingShake: document.getElementById('btnSettingShake'),
    diffButtons: Array.from(document.querySelectorAll('[data-difficulty]')),
    btnResetBest: document.getElementById('btnResetBest'),
    btnResume: document.getElementById('btnResume'),
    btnRestartPause: document.getElementById('btnRestartPause'),
    btnPauseMenu: document.getElementById('btnPauseMenu'),
    btnRestart: document.getElementById('btnRestart'),
    btnGameOverMenu: document.getElementById('btnGameOverMenu'),
    statScore: document.getElementById('statScore'),
    statBest: document.getElementById('statBest'),
    statCycle: document.getElementById('statCycle'),
    statSealed: document.getElementById('statSealed'),
    cycleBanner: document.getElementById('cycleBanner'),
    cycleBannerText: document.getElementById('cycleBannerText'),
    objectivesPanel: document.getElementById('objectivesPanel'),
    objMatch: document.getElementById('objMatch'),
    objMatchCount: document.getElementById('objMatchCount'),
    objKiln: document.getElementById('objKiln'),
    objKilnCount: document.getElementById('objKilnCount'),
    objTemp: document.getElementById('objTemp'),
    objTempCount: document.getElementById('objTempCount'),
    objFrost: document.getElementById('objFrost'),
    objFrostCount: document.getElementById('objFrostCount'),
  };

  // ---------------------------------------------------------------------------
  // Game State
  // ---------------------------------------------------------------------------
  const audio = new CryoAudio();

  const view = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: 1,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  const input = {
    keys: new Set(),
    mouseX: WORLD_W * 0.5,
    mouseY: WORLD_H * 0.5,
    mouseDown: false,
    useMouseAim: false,
    lastMouseMove: 0,
  };

  function loadSettings() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return {
        sfx: typeof parsed.sfx === 'boolean' ? parsed.sfx : true,
        volume: typeof parsed.volume === 'number' ? clamp(parsed.volume, 0, 100) : 100,
        shake: typeof parsed.shake === 'boolean' ? parsed.shake : true,
        difficulty: DIFFICULTY_PROFILES[parsed.difficulty] ? parsed.difficulty : 'standard',
      };
    } catch {
      return { sfx: true, volume: 100, shake: true, difficulty: 'standard' };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage restrictions
    }
  }

  const settings = loadSettings();
  audio.setMuted(!settings.sfx);
  audio.setVolume(settings.volume / 100);

  let bestScore = Math.floor(Number(localStorage.getItem(STORAGE_KEY) || 0));
  ui.titleBestScore.textContent = String(bestScore).padStart(5, '0');

  let state = 'title'; // 'title' | 'playing' | 'paused' | 'gameover'
  let menuView = 'main'; // 'main' | 'howto' | 'settings'
  let elapsed = 0;
  let cycle = 1;
  let cycleTimer = 0;
  let score = 0;
  let sealedCount = 0;
  let breachSpawnTimer = 0;
  let wispSpawnTimer = 0;
  let cellSpawnTimer = 0;
  let shakeTime = 0;
  let shakeMag = 0;
  let bannerTimer = 0;
  let lastHudSync = 0;
  let floorPatternCanvas = null;

  const drone = {
    x: ARENA.cx,
    y: FLOOR_Y - 22,
    vx: 0,
    vy: 0,
    hw: 13, // half width for AABB platform collision
    hh: 20, // half height for AABB platform collision
    facing: 1, // 1 = right, -1 = left
    grounded: false,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    dropTimer: 0,
    invulnTimer: 0,
    suitIntegrity: 3,
    angle: 0,
    coolant: 100,
    maxCoolant: 100,
    firing: false,
    pulseCooldown: 0,
    onPad: false,
    thrusterPhase: 0,
    walkPhase: 0,
    stepTimer: 0,
    stepSide: 1,
    recoil: 0,
  };

  let pods = [];
  let refillPads = [];
  let breaches = [];
  let wisps = [];
  let cryoCells = [];
  let iceCubes = [];
  let frostFractures = [];
  let pyrometerArray = [];
  let selectedFilamentIndex = -1;
  let selectedLaunchAngle = 0;
  let pyrometerSynced = false;
  let stage1Completed = false;
  let currentStage = 1;
  let stageTransitionTimer = 0;
  let transitionAlpha = 0;
  let angledBumpers = [];
  let launchedFilaments = [];
  let kilnZones = [];
  let storageCores = [];
  let footprints = [];
  let particles = [];
  let shockwaves = [];
  let floatingTexts = [];
  let frostMotes = [];
  let machineVents = [];
  let ventVapor = [];

  // Precomputed deterministic icicles & frost crystal silhouettes for crisp edges
  const TOP_ICICLES = [
    [156, 12, 22], [174, 9, 14], [190, 14, 28], [212, 10, 16], [234, 8, 12],
    [396, 10, 18], [412, 14, 29], [430, 9, 15], [446, 11, 20],
    [535, 10, 16], [550, 14, 25], [730, 12, 22], [748, 10, 15],
    [834, 12, 24], [852, 9, 15], [870, 14, 30], [888, 10, 16],
    [1048, 10, 17], [1066, 14, 28], [1086, 9, 15], [1106, 12, 23],
  ];

  const CORNER_FROST = [
    // [x, y, rx, ry, rot]
    [ARENA.x + 14, ARENA.y + 12, 86, 36, -0.35],
    [ARENA.right - 14, ARENA.y + 12, 86, 36, 0.35],
    [ARENA.x + 14, ARENA.bottom - 12, 88, 34, 0.35],
    [ARENA.right - 14, ARENA.bottom - 12, 88, 34, -0.35],
  ];

  // ---------------------------------------------------------------------------
  // Static Environment Pre-render: Clear Game Area, Frozen Walls & Machines
  // ---------------------------------------------------------------------------
  function buildFloorCache() {
    const off = document.createElement('canvas');
    off.width = WORLD_W;
    off.height = WORLD_H;
    const g = off.getContext('2d');

    // 1. Deep outer bulkhead backing
    const bgGrad = g.createLinearGradient(0, 0, 0, WORLD_H);
    bgGrad.addColorStop(0, '#07111d');
    bgGrad.addColorStop(0.5, '#0b1827');
    bgGrad.addColorStop(1, '#050c15');
    g.fillStyle = bgGrad;
    g.fillRect(0, 0, WORLD_W, WORLD_H);

    // Subtle structural steel ribs in outer wall bays
    g.fillStyle = 'rgba(22, 48, 74, 0.32)';
    for (let x = 0; x < WORLD_W; x += 64) {
      g.fillRect(x, 0, 3, WORLD_H);
    }
    for (let y = 0; y < WORLD_H; y += 64) {
      g.fillRect(0, y, WORLD_W, 3);
    }

    // 2. Industrial Wall Machinery Bays (outside the playable arena)
    drawStaticTopMachines(g);
    drawStaticBottomMachines(g);
    drawStaticLeftMachines(g);
    drawStaticRightMachines(g);

    // 3. Frozen Walls & Structural Perimeter Frame around Clear Arena
    drawFrozenPerimeterWalls(g);

    // 4. Clear, High-Contrast Playable Vault Floor
    drawClearArenaFloor(g);

    // 5. Perimeter Rime Frost Shelves & Corner Ice Clusters
    drawPerimeterIce(g);

    floorPatternCanvas = off;
  }

  function drawPipe(g, x1, y1, x2, y2, thickness, baseColor = '#284a66', frostHighlight = true) {
    g.save();
    g.lineCap = 'round';
    // Drop shadow
    g.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    g.lineWidth = thickness + 4;
    g.beginPath();
    g.moveTo(x1, y1 + 3);
    g.lineTo(x2, y2 + 3);
    g.stroke();

    // Pipe body
    g.strokeStyle = baseColor;
    g.lineWidth = thickness;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();

    // Inner specular ridge
    g.strokeStyle = frostHighlight ? 'rgba(180, 238, 255, 0.38)' : 'rgba(255, 255, 255, 0.16)';
    g.lineWidth = Math.max(2, thickness * 0.28);
    g.beginPath();
    g.moveTo(x1, y1 - (y1 === y2 ? thickness * 0.18 : 0));
    g.lineTo(x2, y2 - (y1 === y2 ? thickness * 0.18 : 0));
    g.stroke();
    g.restore();
  }

  function drawPanelBox(g, x, y, w, h, r = 6) {
    const grad = g.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, '#1e3952');
    grad.addColorStop(0.5, '#13273b');
    grad.addColorStop(1, '#0c1b2b');
    g.fillStyle = grad;
    roundRect(g, x, y, w, h, r);
    g.fill();
    g.strokeStyle = 'rgba(115, 212, 245, 0.34)';
    g.lineWidth = 1.6;
    g.stroke();

    // Corner bolts
    g.fillStyle = 'rgba(175, 232, 255, 0.38)';
    const off = 6;
    g.fillRect(x + off, y + off, 2.5, 2.5);
    g.fillRect(x + w - off - 2.5, y + off, 2.5, 2.5);
    g.fillRect(x + off, y + h - off - 2.5, 2.5, 2.5);
    g.fillRect(x + w - off - 2.5, y + h - off - 2.5, 2.5, 2.5);
  }

  function drawStaticTopMachines(g) {
    // Overhead steel pipe runs spanning the ceiling bay
    drawPipe(g, 16, 22, WORLD_W - 16, 22, 12, '#1f3e59');
    drawPipe(g, 16, 40, WORLD_W - 16, 40, 8, '#19354d');

    // Left and right chiller exhaust housings (animated fan blades render live on top)
    const fanCenters = [312, 968];
    for (const fx of fanCenters) {
      drawPanelBox(g, fx - 64, 14, 128, 86, 10);
      // Recessed dark fan shroud
      g.fillStyle = '#060f19';
      g.beginPath();
      g.arc(fx, 57, 34, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(92, 214, 255, 0.45)';
      g.lineWidth = 3;
      g.stroke();

      // Side louver grilles
      g.fillStyle = 'rgba(4, 10, 18, 0.85)';
      for (let i = 0; i < 4; i++) {
        g.fillRect(fx - 56, 30 + i * 14, 14, 7);
        g.fillRect(fx + 42, 30 + i * 14, 14, 7);
      }
    }

    // Center reinforced sealed Cryo Vault Blast Door
    drawPanelBox(g, WORLD_W * 0.5 - 110, 10, 220, 96, 8);
    const doorX = WORLD_W * 0.5 - 78;
    const doorY = 22;
    const doorW = 156;
    const doorH = 82;
    const dGrad = g.createLinearGradient(doorX, doorY, doorX + doorW, doorY + doorH);
    dGrad.addColorStop(0, '#1c3b54');
    dGrad.addColorStop(0.5, '#102437');
    dGrad.addColorStop(1, '#1b3850');
    g.fillStyle = dGrad;
    roundRect(g, doorX, doorY, doorW, doorH, 5);
    g.fill();
    g.strokeStyle = 'rgba(104, 224, 255, 0.42)';
    g.lineWidth = 2;
    g.stroke();

    // Door center seam & interlocking chevron bars
    g.strokeStyle = '#050c14';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(WORLD_W * 0.5, doorY + 4);
    g.lineTo(WORLD_W * 0.5, doorY + doorH - 4);
    g.stroke();

    g.fillStyle = 'rgba(255, 174, 66, 0.25)';
    for (let i = 0; i < 6; i++) {
      g.fillRect(doorX + 10 + i * 24, doorY + doorH - 12, 12, 6);
    }

    // Stenciled vault door label
    g.fillStyle = 'rgba(162, 236, 255, 0.72)';
    g.font = '700 10px "Cascadia Code", Consolas, monospace';
    g.textAlign = 'center';
    g.fillText('LOCKED // AIRLOCK 07', WORLD_W * 0.5, doorY + 26);

    // Door wheel lock
    g.strokeStyle = '#8adcf5';
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(WORLD_W * 0.5, doorY + 50, 11, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.moveTo(WORLD_W * 0.5 - 11, doorY + 50);
    g.lineTo(WORLD_W * 0.5 + 11, doorY + 50);
    g.moveTo(WORLD_W * 0.5, doorY + 39);
    g.lineTo(WORLD_W * 0.5, doorY + 61);
    g.stroke();
  }

  function drawStaticBottomMachines(g) {
    // Heavy manifold pipes along bottom trench
    drawPipe(g, 24, 650, WORLD_W - 24, 650, 14, '#1b3852');
    drawPipe(g, 24, 678, WORLD_W - 24, 678, 10, '#142c42');

    // Vertical feeder pipes bridging into floor conduits
    [280, 1000].forEach((px) => {
      drawPipe(g, px, ARENA.bottom - 2, px, 686, 16, '#234a69');
      // Brass flange coupling
      g.fillStyle = '#4e6f88';
      g.fillRect(px - 13, 636, 26, 8);
      g.strokeStyle = 'rgba(180, 238, 255, 0.32)';
      g.lineWidth = 1;
      g.strokeRect(px - 13, 636, 26, 8);
    });

    // Recessed floor drain grates
    [435, 845].forEach((gx) => {
      g.fillStyle = '#050c14';
      roundRect(g, gx - 48, 632, 96, 62, 6);
      g.fill();
      g.strokeStyle = 'rgba(110, 200, 235, 0.28)';
      g.lineWidth = 2;
      g.stroke();

      g.strokeStyle = '#1b3348';
      g.lineWidth = 3;
      for (let i = -36; i <= 36; i += 12) {
        g.beginPath();
        g.moveTo(gx + i, 636);
        g.lineTo(gx + i, 690);
        g.stroke();
      }
    });

    // Central industrial Cryo Control Console Bank
    drawPanelBox(g, WORLD_W * 0.5 - 125, 628, 250, 74, 8);
    g.fillStyle = '#07131f';
    roundRect(g, WORLD_W * 0.5 - 108, 640, 216, 24, 4);
    g.fill();
    g.strokeStyle = 'rgba(84, 232, 255, 0.32)';
    g.lineWidth = 1;
    g.stroke();

    // Small etched console waveform guide
    g.strokeStyle = 'rgba(84, 232, 255, 0.45)';
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i <= 18; i++) {
      const wx = WORLD_W * 0.5 - 98 + i * 11;
      const wy = 652 + (i % 2 === 0 ? -4 : 4) * (i % 4 === 0 ? 1.4 : 0.6);
      if (i === 0) g.moveTo(wx, wy);
      else g.lineTo(wx, wy);
    }
    g.stroke();

    // Control key rows
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i === 0 ? '#4d6f8a' : '#264660';
      g.fillRect(WORLD_W * 0.5 - 104 + i * 21, 673, 15, 10);
    }
  }

  function drawStaticLeftMachines(g) {
    // Vertical main LN2 manifold pipe
    drawPipe(g, 28, 24, 28, WORLD_H - 24, 14, '#1b3852');
    drawPipe(g, 110, 140, 110, WORLD_H - 140, 10, '#244e6e');

    // Upper & lower Cryogenic Condenser Towers
    const towers = [148, 392];
    towers.forEach((ty, idx) => {
      drawPanelBox(g, 42, ty, 76, 170, 10);

      // Horizontal heat-sink cooling fins
      for (let fy = ty + 20; fy < ty + 96; fy += 11) {
        g.fillStyle = '#081422';
        g.fillRect(52, fy, 56, 6);
        g.fillStyle = 'rgba(128, 224, 255, 0.2)';
        g.fillRect(52, fy, 56, 1.5);
      }

      // Analog pressure dial gauge housing (needle animates live)
      const gx = 80;
      const gy = ty + 130;
      g.fillStyle = '#091826';
      g.beginPath();
      g.arc(gx, gy, 21, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#7ad4ee';
      g.lineWidth = 2.5;
      g.stroke();

      // Safe/danger arc ticks
      g.strokeStyle = '#54e8ff';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(gx, gy, 15, Math.PI * 0.8, Math.PI * 1.6);
      g.stroke();
      g.strokeStyle = '#ff9c3a';
      g.beginPath();
      g.arc(gx, gy, 15, Math.PI * 1.6, Math.PI * 2.15);
      g.stroke();

      // Red manual valve wheel between towers
      if (idx === 0) {
        const vx = 80;
        const vy = 356;
        g.strokeStyle = '#c45b4e';
        g.lineWidth = 4;
        g.beginPath();
        g.arc(vx, vy, 16, 0, Math.PI * 2);
        g.stroke();
        g.strokeStyle = '#f28b78';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(vx - 16, vy);
        g.lineTo(vx + 16, vy);
        g.moveTo(vx, vy - 16);
        g.lineTo(vx, vy + 16);
        g.stroke();
        g.fillStyle = '#e8f5ff';
        g.beginPath();
        g.arc(vx, vy, 4, 0, Math.PI * 2);
        g.fill();
      }
    });

    // Horizontal feed pipes connecting left condensers into vault wall
    drawPipe(g, 112, 232, ARENA.x + 4, 232, 12, '#2a5a7a');
    drawPipe(g, 112, 480, ARENA.x + 4, 480, 12, '#2a5a7a');
  }

  function drawStaticRightMachines(g) {
    // Vertical return cryo conduit
    drawPipe(g, WORLD_W - 28, 24, WORLD_W - 28, WORLD_H - 24, 14, '#1b3852');
    drawPipe(g, WORLD_W - 110, 140, WORLD_W - 110, WORLD_H - 140, 10, '#244e6e');

    // Upper & lower LN2 Storage Cylinder Tanks (liquid animates live)
    const tanks = [148, 392];
    tanks.forEach((ty) => {
      drawPanelBox(g, WORLD_W - 118, ty, 76, 170, 10);

      // Tank glass outer casing
      const tx = WORLD_W - 99;
      const tw = 38;
      const th = 128;
      const ty0 = ty + 20;

      g.fillStyle = '#061422';
      roundRect(g, tx, ty0, tw, th, 14);
      g.fill();
      g.strokeStyle = 'rgba(130, 235, 255, 0.52)';
      g.lineWidth = 2;
      g.stroke();

      // Graduation tick marks
      g.fillStyle = 'rgba(180, 244, 255, 0.48)';
      for (let m = ty0 + 20; m < ty0 + th - 14; m += 16) {
        g.fillRect(tx + 4, m, 9, 1.5);
      }

      // Metallic top/bottom tank end-caps
      g.fillStyle = '#2d5572';
      roundRect(g, tx - 3, ty0 - 4, tw + 6, 12, 4);
      g.fill();
      roundRect(g, tx - 3, ty0 + th - 8, tw + 6, 12, 4);
      g.fill();
    });

    // Horizontal feed pipes connecting tanks into vault wall
    drawPipe(g, ARENA.right - 4, 232, WORLD_W - 112, 232, 12, '#2a5a7a');
    drawPipe(g, ARENA.right - 4, 480, WORLD_W - 112, 480, 12, '#2a5a7a');

    // Side status junction box between right tanks
    drawPanelBox(g, WORLD_W - 108, 336, 56, 40, 6);
    g.fillStyle = '#ff9c3a';
    g.beginPath();
    g.arc(WORLD_W - 90, 356, 4, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#54e8ff';
    g.beginPath();
    g.arc(WORLD_W - 70, 356, 4, 0, Math.PI * 2);
    g.fill();
  }

  function drawFrozenPerimeterWalls(g) {
    const pad = 12;
    const x = ARENA.x - pad;
    const y = ARENA.y - pad;
    const w = ARENA.w + pad * 2;
    const h = ARENA.h + pad * 2;

    // Thick beveled frozen-steel wall collar
    const wallGrad = g.createLinearGradient(x, y, x, y + h);
    wallGrad.addColorStop(0, '#3a6c8e');
    wallGrad.addColorStop(0.18, '#234a68');
    wallGrad.addColorStop(0.82, '#183750');
    wallGrad.addColorStop(1, '#2b597a');
    g.fillStyle = wallGrad;
    roundRect(g, x, y, w, h, 20);
    g.fill();

    // Subtle frosted outer edge glow
    g.strokeStyle = 'rgba(130, 235, 255, 0.5)';
    g.lineWidth = 3;
    roundRect(g, x, y, w, h, 20);
    g.stroke();

    // Recessed corner structural pillars (heavy frozen steel bumpers)
    const pillars = [
      [ARENA.x - 16, ARENA.y - 16],
      [ARENA.right - 22, ARENA.y - 16],
      [ARENA.x - 16, ARENA.bottom - 22],
      [ARENA.right - 22, ARENA.bottom - 22],
    ];
    for (const [px, py] of pillars) {
      drawPanelBox(g, px, py, 38, 38, 8);
      // Ice cap highlight
      g.fillStyle = 'rgba(205, 248, 255, 0.34)';
      g.beginPath();
      g.roundRect(px + 5, py + 5, 28, 8, 4);
      g.fill();
    }

    // Inner drop shadow lip casting depth onto playable deck
    g.strokeStyle = 'rgba(2, 8, 16, 0.8)';
    g.lineWidth = 10;
    roundRect(g, ARENA.x - 2, ARENA.y - 2, ARENA.w + 4, ARENA.h + 4, 14);
    g.stroke();
  }

  function drawClearArenaFloor(g) {
    const { x: x0, y: y0, w: vw, h: vh } = ARENA;

    g.save();
    roundRect(g, x0, y0, vw, vh, 14);
    g.clip();

    // Clean, slightly brighter cold-slate floor for strong entity readability
    const floorGrad = g.createRadialGradient(
      ARENA.cx, ARENA.cy, 60,
      ARENA.cx, ARENA.cy, vw * 0.62
    );
    floorGrad.addColorStop(0, '#18334a');
    floorGrad.addColorStop(0.65, '#11263a');
    floorGrad.addColorStop(1, '#0c1c2c');
    g.fillStyle = floorGrad;
    g.fillRect(x0, y0, vw, vh);

    // Crisp recessed floor decking grid (64x64)
    const tile = 64;
    for (let ty = y0; ty < y0 + vh; ty += tile) {
      for (let tx = x0; tx < x0 + vw; tx += tile) {
        const checker = (((tx - x0) / tile) + ((ty - y0) / tile)) % 2 === 0;
        g.fillStyle = checker ? 'rgba(130, 210, 245, 0.035)' : 'rgba(5, 14, 24, 0.1)';
        g.fillRect(tx, ty, tile, tile);

        g.strokeStyle = 'rgba(108, 206, 240, 0.11)';
        g.lineWidth = 1;
        g.strokeRect(tx + 0.5, ty + 0.5, tile - 1, tile - 1);

        // Micro rivets at intersections
        g.fillStyle = 'rgba(170, 232, 255, 0.16)';
        g.fillRect(tx + 5, ty + 5, 2, 2);
        g.fillRect(tx + tile - 7, ty + 5, 2, 2);
        g.fillRect(tx + 5, ty + tile - 7, 2, 2);
        g.fillRect(tx + tile - 7, ty + tile - 7, 2, 2);
      }
    }

    // Center maintenance aisle clearly separated from pod storage zones
    g.fillStyle = 'rgba(84, 232, 255, 0.045)';
    g.fillRect(ARENA.cx - 88, y0, 176, vh);

    g.strokeStyle = 'rgba(84, 232, 255, 0.24)';
    g.setLineDash([14, 10]);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(ARENA.cx - 88, y0 + 18);
    g.lineTo(ARENA.cx - 88, y0 + vh - 18);
    g.moveTo(ARENA.cx + 88, y0 + 18);
    g.lineTo(ARENA.cx + 88, y0 + vh - 18);
    g.stroke();
    g.setLineDash([]);

    // Floor cryo-pipe trenches feeding the two pod banks
    [280, 1000].forEach((cx) => {
      g.strokeStyle = 'rgba(30, 108, 144, 0.34)';
      g.lineWidth = 10;
      g.beginPath();
      g.moveTo(cx, y0);
      g.lineTo(cx, y0 + vh);
      g.stroke();

      g.strokeStyle = 'rgba(110, 232, 255, 0.22)';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cx, y0);
      g.lineTo(cx, y0 + vh);
      g.stroke();
    });

    // Subtle circular center bay reticle for instant spatial orientation
    g.strokeStyle = 'rgba(120, 230, 255, 0.14)';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(ARENA.cx, ARENA.cy, 62, 0, Math.PI * 2);
    g.stroke();

    g.fillStyle = 'rgba(160, 235, 255, 0.16)';
    g.font = '700 13px "Cascadia Code", Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('BAY 07', ARENA.cx, ARENA.cy);

    // Subtle industrial hazard stripe trim along inner top/bottom border
    g.fillStyle = 'rgba(255, 178, 66, 0.11)';
    for (let hx = x0 - 16; hx < x0 + vw + 16; hx += 42) {
      g.beginPath();
      g.moveTo(hx, y0);
      g.lineTo(hx + 16, y0);
      g.lineTo(hx + 6, y0 + 8);
      g.lineTo(hx - 10, y0 + 8);
      g.closePath();
      g.fill();

      g.beginPath();
      g.moveTo(hx, y0 + vh);
      g.lineTo(hx + 16, y0 + vh);
      g.lineTo(hx + 6, y0 + vh - 8);
      g.lineTo(hx - 10, y0 + vh - 8);
      g.closePath();
      g.fill();
    }

    // Inner frost creep strictly around the arena edges (keeps center clear!)
    const edgeGlows = [
      [x0, y0, 145],
      [x0 + vw, y0, 145],
      [x0, y0 + vh, 145],
      [x0 + vw, y0 + vh, 145],
    ];
    for (const [fx, fy, fr] of edgeGlows) {
      const fg = g.createRadialGradient(fx, fy, 6, fx, fy, fr);
      fg.addColorStop(0, 'rgba(198, 245, 255, 0.24)');
      fg.addColorStop(0.45, 'rgba(120, 224, 255, 0.08)');
      fg.addColorStop(1, 'rgba(120, 224, 255, 0)');
      g.fillStyle = fg;
      g.beginPath();
      g.arc(fx, fy, fr, 0, Math.PI * 2);
      g.fill();
    }

    // Clean inner boundary rim highlight
    g.strokeStyle = 'rgba(122, 234, 255, 0.42)';
    g.lineWidth = 2;
    roundRect(g, x0 + 1, y0 + 1, vw - 2, vh - 2, 13);
    g.stroke();

    g.restore();
  }

  function drawPerimeterIce(g) {
    // Organic frost cushions hugging the 4 frozen walls
    g.save();
    for (const [cx, cy, rx, ry, rot] of CORNER_FROST) {
      g.save();
      g.translate(cx, cy);
      g.rotate(rot);
      const fg = g.createRadialGradient(0, 0, 2, 0, 0, rx);
      fg.addColorStop(0, 'rgba(225, 250, 255, 0.48)');
      fg.addColorStop(0.55, 'rgba(148, 232, 255, 0.22)');
      fg.addColorStop(1, 'rgba(120, 220, 255, 0)');
      g.fillStyle = fg;
      g.scale(1, ry / rx);
      g.beginPath();
      g.arc(0, 0, rx, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }

    // Sharp crystalline ice shards along the inner wall edges
    const crystalClusters = [
      // Left wall ice
      [ARENA.x - 4, 200, 1, 0],
      [ARENA.x - 4, 340, 1, 0],
      [ARENA.x - 4, 520, 1, 0],
      // Right wall ice
      [ARENA.right + 4, 215, -1, 0],
      [ARENA.right + 4, 370, -1, 0],
      [ARENA.right + 4, 515, -1, 0],
    ];
    for (const [ix, iy, dir] of crystalClusters) {
      g.fillStyle = 'rgba(195, 245, 255, 0.55)';
      g.strokeStyle = 'rgba(255, 255, 255, 0.65)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(ix, iy - 16);
      g.lineTo(ix + dir * 18, iy - 5);
      g.lineTo(ix + dir * 10, iy + 2);
      g.lineTo(ix + dir * 22, iy + 11);
      g.lineTo(ix, iy + 18);
      g.closePath();
      g.fill();
      g.stroke();
    }

    // Top inner rim snow/rime cap
    g.fillStyle = 'rgba(218, 248, 255, 0.36)';
    g.beginPath();
    g.roundRect(ARENA.x + 16, ARENA.y - 8, ARENA.w - 32, 9, 5);
    g.fill();

    // Hanging translucent icicles along top frozen wall
    for (const [ix, iw, ih] of TOP_ICICLES) {
      const ig = g.createLinearGradient(ix, ARENA.y - 3, ix, ARENA.y + ih);
      ig.addColorStop(0, 'rgba(225, 250, 255, 0.85)');
      ig.addColorStop(0.55, 'rgba(130, 226, 255, 0.62)');
      ig.addColorStop(1, 'rgba(190, 246, 255, 0.15)');
      g.fillStyle = ig;
      g.beginPath();
      g.moveTo(ix - iw * 0.5, ARENA.y - 3);
      g.lineTo(ix + iw * 0.5, ARENA.y - 3);
      g.lineTo(ix, ARENA.y + ih);
      g.closePath();
      g.fill();

      // Glint highlight on left edge
      g.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(ix - iw * 0.35, ARENA.y - 2);
      g.lineTo(ix - 0.5, ARENA.y + ih - 3);
      g.stroke();
    }
    g.restore();
  }

  function roundRect(context, x, y, w, h, r) {
    context.beginPath();
    context.roundRect(x, y, w, h, r);
  }

  // ---------------------------------------------------------------------------
  // Entity Initialization
  // ---------------------------------------------------------------------------
  function initFrostMotes() {
    frostMotes = [];
    for (let i = 0; i < 65; i++) {
      frostMotes.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: 1 + Math.random() * 2.2,
        vx: -12 + Math.random() * 24,
        vy: 10 + Math.random() * 22,
        alpha: 0.14 + Math.random() * 0.36,
        twinkle: Math.random() * Math.PI * 2,
      });
    }
  }

  function setupVaultEntities() {
    // Two symmetrical banks of cryo-pods aligned to floor conduit trenches
    const leftX = 280;
    const rightX = 1000;
    const rows = [225, 367, 509];
    pods = [];
    let id = 1;
    for (const y of rows) {
      pods.push(createPod(`A-${id}`, leftX, y));
      pods.push(createPod(`B-${id}`, rightX, y));
      id++;
    }

    // LN2 refill docking pads inside the clear central corridor
    refillPads = [
      { x: ARENA.cx, y: ARENA.y + 82, r: 42, phase: 0 },
      { x: ARENA.cx, y: ARENA.bottom - 82, r: 42, phase: Math.PI },
    ];

    // Wall vent origins for soft atmospheric vapor plumes
    machineVents = [
      { x: ARENA.x + 2, y: 232, dirX: 1, dirY: 0 },
      { x: ARENA.x + 2, y: 480, dirX: 1, dirY: 0 },
      { x: ARENA.right - 2, y: 232, dirX: -1, dirY: 0 },
      { x: ARENA.right - 2, y: 480, dirX: -1, dirY: 0 },
    ];
    ventVapor = [];

    breaches = [];
    wisps = [];
    cryoCells = [];
    footprints = [];
    particles = [];
    shockwaves = [];
    floatingTexts = [];

    // Dangerous patrolling ice cubes with crimson hazard cores
    iceCubes = [
      { x: 340, y: FLOOR_Y - 30, w: 30, h: 30, minX: 270, maxX: 560, speed: 95, dir: 1, phase: 0 },
      { x: 900, y: FLOOR_Y - 30, w: 30, h: 30, minX: 700, maxX: 990, speed: 105, dir: -1, phase: 1.5 },
      { x: 560, y: 396 - 30, w: 30, h: 30, minX: 500, maxX: 750, speed: 120, dir: 1, phase: 2.8 },
      { x: 920, y: 478 - 30, w: 28, h: 28, minX: 880, maxX: 1060, speed: 92, dir: -1, phase: 4.1 },
    ];

    // Multiple kiln zones with individual temperature indicators, activation states & pyrometer circuit links
    kilnZones = [
      { id: 'KILN-1', channelId: 'CH-1', color: '#54e8ff', x: 256, y: FLOOR_Y - 12, w: 120, h: 12, temp: 260, minTemp: 120, maxTemp: 950, active: false, state: 'IDLE', cooldown: 0 },
      { id: 'KILN-2', channelId: 'CH-2', color: '#ffaa3b', x: 580, y: 396 - 12, w: 120, h: 12, temp: 620, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
      { id: 'KILN-3', channelId: 'CH-3', color: '#ff56c8', x: 904, y: FLOOR_Y - 12, w: 120, h: 12, temp: 510, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
    ];

    // Fragile storage cores with strict temperature limits (damaged by excessive kiln heat)
    storageCores = [
      { id: 'CORE-A', kilnId: 'KILN-1', x: 316, y: 478 - 22, r: 16, temp: -165, safeTemp: -196, limitTemp: -60, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-B', kilnId: 'KILN-2', x: 640, y: 222 - 22, r: 16, temp: -120, safeTemp: -196, limitTemp: -60, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-C', kilnId: 'KILN-3', x: 964, y: 478 - 22, r: 16, temp: -135, safeTemp: -196, limitTemp: -60, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
    ];

    // Brittle frost fractures spanning key gaps (crack and break on approach or step)
    frostFractures = [
      { x: 408, y: 478, w: 84, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 788, y: 478, w: 84, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 408, y: 304, w: 96, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 776, y: 304, w: 96, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
    ];

    // Angled reflector bumper walls that redirect launched filaments via indirect rebounds
    angledBumpers = [
      { x1: 420, y1: 185, x2: 495, y2: 145, hitFlash: 0 },
      { x1: 785, y1: 145, x2: 860, y2: 185, hitFlash: 0 },
      { x1: 400, y1: 375, x2: 465, y2: 430, hitFlash: 0 },
      { x1: 815, y1: 430, x2: 880, y2: 375, hitFlash: 0 },
    ];
    launchedFilaments = [];
    selectedFilamentIndex = -1;
    pyrometerSynced = false;
    stage1Completed = false;
    pyrometerArray = [
      {
        id: 'CH-1',
        color: '#54e8ff',
        glow: 'rgba(84, 232, 255, 0.55)',
        ex: ARENA.x + 18,
        ey: 180,
        rx: ARENA.right - 22,
        ry: 460,
        frostValue: -192,
        targetValue: -196,
        phase: 0.0,
        calibrated: 0,
        matched: false,
        mismatchFlash: 0,
      },
      {
        id: 'CH-2',
        color: '#ffaa3b',
        glow: 'rgba(255, 170, 59, 0.55)',
        ex: ARENA.x + 18,
        ey: 214,
        rx: ARENA.right - 22,
        ry: 180,
        frostValue: -168,
        targetValue: -196,
        phase: 1.5,
        calibrated: 0,
        matched: false,
        mismatchFlash: 0,
      },
      {
        id: 'CH-3',
        color: '#ff56c8',
        glow: 'rgba(255, 86, 200, 0.55)',
        ex: ARENA.x + 18,
        ey: 248,
        rx: ARENA.right - 22,
        ry: 556,
        frostValue: -154,
        targetValue: -196,
        phase: 3.1,
        calibrated: 0,
        matched: false,
        mismatchFlash: 0,
      },
      {
        id: 'CH-4',
        color: '#69ff9c',
        glow: 'rgba(105, 255, 156, 0.55)',
        ex: ARENA.x + 18,
        ey: 282,
        rx: ARENA.right - 22,
        ry: 286,
        frostValue: -181,
        targetValue: -196,
        phase: 4.7,
        calibrated: 0,
        matched: false,
        mismatchFlash: 0,
      },
    ];
  }

  function getNozzlePos() {
    const localX = 27 - drone.recoil * 4;
    const localY = 9;
    const c = Math.cos(drone.angle);
    const s = Math.sin(drone.angle);
    return {
      x: drone.x + localX * c - localY * s,
      y: drone.y + localX * s + localY * c,
    };
  }

  function createPod(label, x, y) {
    return {
      label,
      x,
      y,
      r: CONFIG.podRadius,
      heat: 0.08 + Math.random() * 0.05, // 0 = -196C, 1 = 0C (thawed)
      lost: false,
      frostGlow: 0,
      pulsePhase: Math.random() * Math.PI * 2,
      critAlerted: false,
    };
  }

  function resetGame() {
    elapsed = 0;
    cycle = 1;
    cycleTimer = 0;
    score = 0;
    sealedCount = 0;
    breachSpawnTimer = 4.2;
    wispSpawnTimer = 16;
    cellSpawnTimer = 10;
    shakeTime = 0;
    shakeMag = 0;

    drone.x = 460;
    drone.y = FLOOR_Y - drone.hh;
    drone.vx = 0;
    drone.vy = 0;
    drone.facing = 1;
    drone.grounded = true;
    drone.coyoteTimer = 0;
    drone.jumpBufferTimer = 0;
    drone.dropTimer = 0;
    drone.invulnTimer = 0;
    drone.suitIntegrity = 3;
    drone.angle = 0;
    drone.coolant = drone.maxCoolant;
    drone.firing = false;
    drone.pulseCooldown = 0;
    drone.onPad = false;
    drone.walkPhase = 0;
    drone.stepTimer = 0;
    drone.recoil = 0;

    setupVaultEntities();
    // Start Stage 1 gently with one mild thermal breach so players can learn movement & pyrometer controls
    spawnBreach(ARENA.cx + (Math.random() < 0.5 ? -165 : 165), ARENA.cy);
    showCycleBanner('STAGE 1 · CRYOGENIC VAULT');
    syncHud(true);
  }

  function loadStage2() {
    currentStage = 2;
    cycle = Math.max(cycle, 2);
    cycleTimer = 0;
    drone.coolant = drone.maxCoolant;
    drone.x = 240;
    drone.y = FLOOR_Y - drone.hh;
    drone.vx = 0;
    drone.vy = 0;
    launchedFilaments = [];
    selectedFilamentIndex = -1;
    pyrometerSynced = false;

    // Difficult Stage 2 multi-bounce angled bumper labyrinth (7 precision deflectors)
    angledBumpers = [
      { x1: 320, y1: 170, x2: 395, y2: 230, hitFlash: 0 },
      { x1: 520, y1: 145, x2: 615, y2: 145, hitFlash: 0 },
      { x1: 685, y1: 145, x2: 780, y2: 145, hitFlash: 0 },
      { x1: 870, y1: 225, x2: 945, y2: 165, hitFlash: 0 },
      { x1: 390, y1: 430, x2: 470, y2: 365, hitFlash: 0 },
      { x1: 590, y1: 295, x2: 690, y2: 335, hitFlash: 0 },
      { x1: 810, y1: 365, x2: 890, y2: 430, hitFlash: 0 },
    ];

    // Faster, more numerous patrolling dangerous ice cubes
    iceCubes = [
      { x: 310, y: FLOOR_Y - 30, w: 30, h: 30, minX: 256, maxX: 580, speed: 145, dir: 1, phase: 0 },
      { x: 860, y: FLOOR_Y - 30, w: 30, h: 30, minX: 695, maxX: 1005, speed: 155, dir: -1, phase: 1.4 },
      { x: 540, y: 396 - 30, w: 30, h: 30, minX: 496, maxX: 758, speed: 160, dir: 1, phase: 2.5 },
      { x: 210, y: 478 - 28, w: 28, h: 28, minX: 188, maxX: 378, speed: 130, dir: 1, phase: 3.3 },
      { x: 910, y: 478 - 28, w: 28, h: 28, minX: 876, maxX: 1068, speed: 135, dir: -1, phase: 4.2 },
    ];

    // Stage 2: Complex 6-channel filament color combinations & cross-arranged receivers
    pyrometerArray = [
      { id: 'CH-1', color: '#54e8ff', glow: 'rgba(84, 232, 255, 0.55)', ex: ARENA.x + 18, ey: 162, rx: ARENA.right - 22, ry: 556, frostValue: -158, targetValue: -196, phase: 0.0, calibrated: 0, matched: false, mismatchFlash: 0 },
      { id: 'CH-2', color: '#ffaa3b', glow: 'rgba(255, 170, 59, 0.55)', ex: ARENA.x + 18, ey: 194, rx: ARENA.right - 22, ry: 318, frostValue: -134, targetValue: -196, phase: 1.1, calibrated: 0, matched: false, mismatchFlash: 0 },
      { id: 'CH-3', color: '#ff56c8', glow: 'rgba(255, 86, 200, 0.55)', ex: ARENA.x + 18, ey: 226, rx: ARENA.right - 22, ry: 168, frostValue: -128, targetValue: -196, phase: 2.2, calibrated: 0, matched: false, mismatchFlash: 0 },
      { id: 'CH-4', color: '#69ff9c', glow: 'rgba(105, 255, 156, 0.55)', ex: ARENA.x + 18, ey: 258, rx: ARENA.right - 22, ry: 486, frostValue: -146, targetValue: -196, phase: 3.3, calibrated: 0, matched: false, mismatchFlash: 0 },
      { id: 'CH-5', color: '#ffe047', glow: 'rgba(255, 224, 71, 0.55)', ex: ARENA.x + 18, ey: 290, rx: ARENA.right - 22, ry: 244, frostValue: -142, targetValue: -196, phase: 4.4, calibrated: 0, matched: false, mismatchFlash: 0 },
      { id: 'CH-6', color: '#a77bff', glow: 'rgba(167, 123, 255, 0.55)', ex: ARENA.x + 18, ey: 322, rx: ARENA.right - 22, ry: 404, frostValue: -136, targetValue: -196, phase: 5.5, calibrated: 0, matched: false, mismatchFlash: 0 },
    ];

    // Stage 2: 5 hotter temperature-sensitive kiln zones linked to CH-1..CH-5
    kilnZones = [
      { id: 'KILN-1', channelId: 'CH-1', color: '#54e8ff', x: 256, y: FLOOR_Y - 12, w: 112, h: 12, temp: 620, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
      { id: 'KILN-2', channelId: 'CH-2', color: '#ffaa3b', x: 580, y: 396 - 12, w: 112, h: 12, temp: 680, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
      { id: 'KILN-3', channelId: 'CH-3', color: '#ff56c8', x: 904, y: FLOOR_Y - 12, w: 112, h: 12, temp: 710, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
      { id: 'KILN-4', channelId: 'CH-4', color: '#69ff9c', x: 214, y: 304 - 12, w: 100, h: 12, temp: 650, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
      { id: 'KILN-5', channelId: 'CH-5', color: '#ffe047', x: 924, y: 304 - 12, w: 100, h: 12, temp: 740, minTemp: 120, maxTemp: 950, active: true, state: 'ACTIVE', cooldown: 0 },
    ];

    // Stage 2: 5 fragile storage cores with stricter -75°C temperature limits
    storageCores = [
      { id: 'CORE-A', kilnId: 'KILN-1', x: 312, y: 478 - 22, r: 16, temp: -108, safeTemp: -196, limitTemp: -75, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-B', kilnId: 'KILN-2', x: 640, y: 222 - 22, r: 16, temp: -102, safeTemp: -196, limitTemp: -75, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-C', kilnId: 'KILN-3', x: 960, y: 478 - 22, r: 16, temp: -98, safeTemp: -196, limitTemp: -75, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-D', kilnId: 'KILN-4', x: 264, y: 190, r: 15, temp: -112, safeTemp: -196, limitTemp: -75, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
      { id: 'CORE-E', kilnId: 'KILN-5', x: 974, y: 190, r: 15, temp: -104, safeTemp: -196, limitTemp: -75, integrity: 100, damaged: false, shattered: false, alertTimer: 0 },
    ];

    // Stage 2: More challenging brittle frost fractures with carefully designed safe routes
    // Safe Route A (Lower): Container tops -> Floor -> Center platform
    // Safe Route B (Upper): Left container -> High metallic catwalk (222) -> Right platform
    frostFractures = [
      { x: 408, y: 478, w: 84, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 788, y: 478, w: 84, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 408, y: 304, w: 96, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 776, y: 304, w: 96, h: 16, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 452, y: 222, w: 84, h: 14, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 744, y: 222, w: 84, h: 14, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
      { x: 600, y: 312, w: 80, h: 14, state: 'solid', timer: 0, crackLevel: 0, shake: 0, regrow: 1 },
    ];

    audio.playCycleUp();
    transitionAlpha = 0.85;
    showCycleBanner('STAGE 2 · THERMAL LABYRINTH');
    syncHud(true);
  }

  function showCycleBanner(text) {
    ui.cycleBannerText.textContent = text;
    ui.cycleBanner.classList.add('show');
    bannerTimer = 2.1;
  }

  function triggerShake(magnitude, duration) {
    if (!settings.shake) return;
    shakeMag = Math.max(shakeMag, magnitude);
    shakeTime = Math.max(shakeTime, duration);
  }

  // ---------------------------------------------------------------------------
  // Spawners
  // ---------------------------------------------------------------------------
  function findSafeSpawn(minDistPod = 92, minDistDrone = 110, minDistBreach = 92) {
    const padX = 58;
    const padY = 58;
    for (let attempt = 0; attempt < 36; attempt++) {
      const x = ARENA.x + padX + Math.random() * (ARENA.w - padX * 2);
      const y = ARENA.y + padY + Math.random() * (ARENA.h - padY * 2);

      let ok = dist(x, y, drone.x, drone.y) >= minDistDrone;
      if (!ok) continue;

      for (const p of pods) {
        if (dist(x, y, p.x, p.y) < minDistPod) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const rp of refillPads) {
        if (dist(x, y, rp.x, rp.y) < rp.r + 48) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const b of breaches) {
        if (dist(x, y, b.x, b.y) < minDistBreach) {
          ok = false;
          break;
        }
      }
      if (ok) return { x, y };
    }
    return { x: WORLD_W * 0.5 + (Math.random() - 0.5) * 260, y: WORLD_H * 0.5 + (Math.random() - 0.5) * 180 };
  }

  function spawnBreach(forcedX = null, forcedY = null) {
    const pos = forcedX !== null ? { x: forcedX, y: forcedY } : findSafeSpawn();
    const maxStability = 1 + (cycle - 1) * 0.18;
    breaches.push({
      x: pos.x,
      y: pos.y,
      r: 26,
      stability: maxStability, // drops to 0 when cooled/sealed
      maxStability,
      heatOutput: (0.048 + (cycle - 1) * 0.008) * DIFFICULTY_PROFILES[settings.difficulty].heatMult,
      phase: Math.random() * Math.PI * 2,
      sparkTimer: 0,
      wispCooldown: 7 + Math.random() * 5,
      hitFlash: 0,
    });

    // Steam burst on breach opening
    spawnBurst(pos.x, pos.y, 16, '#ff8e3c', 110, 0.55, 4);
    triggerShake(4, 0.14);
  }

  function spawnWisp(sourceBreach = null) {
    const activePods = pods.filter((p) => !p.lost);
    if (activePods.length === 0) return;

    const origin = sourceBreach || findSafeSpawn(100, 140, 20);
    const targetPod = activePods[Math.floor(Math.random() * activePods.length)];
    wisps.push({
      x: origin.x,
      y: origin.y,
      r: 13,
      vx: 0,
      vy: 0,
      hp: 0.55 + cycle * 0.06,
      maxHp: 0.55 + cycle * 0.06,
      speed: 68 + Math.min(85, cycle * 9),
      targetLabel: targetPod.label,
      phase: Math.random() * Math.PI * 2,
      hitFlash: 0,
    });
  }

  function spawnCryoCell() {
    if (cryoCells.length >= 2) return;
    const pos = findSafeSpawn(80, 100, 75);
    cryoCells.push({
      x: pos.x,
      y: pos.y,
      r: 14,
      life: 16,
      phase: Math.random() * Math.PI * 2,
    });
  }

  // ---------------------------------------------------------------------------
  // Particles, Shockwaves & Floating Callouts
  // ---------------------------------------------------------------------------
  function spawnBurst(x, y, count, color, speed = 130, life = 0.5, size = 3.2) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.3 + Math.random() * 0.8);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: life * (0.6 + Math.random() * 0.6),
        maxLife: life,
        size: size * (0.55 + Math.random() * 0.75),
        color,
        drag: 3.1,
      });
    }
  }

  function addFloatingText(x, y, text, color = '#9ef4ff') {
    floatingTexts.push({
      x,
      y,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
    });
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function activateCryoPulse() {
    if (state !== 'playing') return;
    if (drone.pulseCooldown > 0 || drone.coolant < CONFIG.pulseCost) return;

    drone.pulseCooldown = CONFIG.pulseCooldown;
    drone.coolant = Math.max(0, drone.coolant - CONFIG.pulseCost);
    audio.playPulse();
    triggerShake(9, 0.28);

    shockwaves.push({
      x: drone.x,
      y: drone.y,
      r: 18,
      maxR: CONFIG.pulseRadius,
      life: 0.48,
      maxLife: 0.48,
    });

    spawnBurst(drone.x, drone.y, 34, '#7bf0ff', 280, 0.55, 4.2);
    addFloatingText(drone.x, drone.y - 28, 'CRYO-PULSE', '#7bf0ff');

    // Cool nearby pods
    for (const pod of pods) {
      if (pod.lost) continue;
      if (dist(drone.x, drone.y, pod.x, pod.y) <= CONFIG.pulseRadius + pod.r) {
        pod.heat = Math.max(0, pod.heat - 0.36);
        pod.frostGlow = 1;
        spawnBurst(pod.x, pod.y, 12, '#a8f8ff', 90, 0.45, 3);
      }
    }

    // Heavily suppress nearby breaches
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      if (dist(drone.x, drone.y, b.x, b.y) <= CONFIG.pulseRadius + b.r) {
        b.stability -= 1.05;
        b.hitFlash = 1;
        if (b.stability <= 0) {
          sealBreach(i);
        }
      }
    }

    // Shatter nearby heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      if (dist(drone.x, drone.y, w.x, w.y) <= CONFIG.pulseRadius + w.r) {
        spawnBurst(w.x, w.y, 14, '#8ff5ff', 160, 0.42, 3.2);
        addFloatingText(w.x, w.y - 12, '+80', '#9ef4ff');
        score += 80;
        wisps.splice(i, 1);
      }
    }
  }

  function sealBreach(index) {
    const b = breaches[index];
    if (!b) return;
    sealedCount += 1;
    const pts = 150 + (cycle - 1) * 25;
    score += pts;
    drone.coolant = Math.min(drone.maxCoolant, drone.coolant + 14);
    audio.playSeal();
    spawnBurst(b.x, b.y, 24, '#6cf0ff', 175, 0.6, 3.8);
    spawnBurst(b.x, b.y, 10, '#ffffff', 95, 0.42, 2.5);
    addFloatingText(b.x, b.y - 18, `SEALED +${pts}`, '#7bf0ff');
    breaches.splice(index, 1);
  }

  // ---------------------------------------------------------------------------
  // State Transitions
  // ---------------------------------------------------------------------------
  function setOverlayVisibility() {
    ui.titleOverlay.classList.toggle('overlay-visible', state === 'title' && menuView === 'main');
    ui.howToPlayOverlay.classList.toggle('overlay-visible', state === 'title' && menuView === 'howto');
    ui.settingsOverlay.classList.toggle('overlay-visible', state === 'title' && menuView === 'settings');
    ui.pauseOverlay.classList.toggle('overlay-visible', state === 'paused');
    if (ui.stageCompleteOverlay) {
      ui.stageCompleteOverlay.classList.toggle('overlay-visible', state === 'stagecomplete');
    }
    ui.gameOverOverlay.classList.toggle('overlay-visible', state === 'gameover');
    ui.hud.classList.toggle('hidden', state === 'title');
    if (ui.objectivesPanel) {
      ui.objectivesPanel.classList.toggle('hidden', state !== 'playing');
    }
  }

  function syncSettingsUI() {
    ui.btnSettingSfx.textContent = settings.sfx ? 'ON' : 'OFF';
    ui.btnSettingSfx.classList.toggle('active', settings.sfx);
    ui.btnSettingSfx.setAttribute('aria-pressed', String(settings.sfx));
    ui.muteIcon.textContent = settings.sfx ? 'SFX ON' : 'SFX OFF';

    ui.inputVolume.value = String(settings.volume);
    ui.volumeValue.textContent = `${settings.volume}%`;

    ui.btnSettingShake.textContent = settings.shake ? 'ON' : 'OFF';
    ui.btnSettingShake.classList.toggle('active', settings.shake);
    ui.btnSettingShake.setAttribute('aria-pressed', String(settings.shake));

    for (const btn of ui.diffButtons) {
      btn.classList.toggle('active', btn.dataset.difficulty === settings.difficulty);
    }
  }

  function openMenuView(targetView) {
    audio.unlock();
    state = 'title';
    menuView = targetView;
    audio.updateBeam(false);
    ui.cycleBanner.classList.remove('show');
    setOverlayVisibility();
  }

  function startGame() {
    audio.unlock();
    menuView = 'main';
    currentStage = 1;
    transitionAlpha = 0.72;
    resetGame();
    state = 'playing';
    setOverlayVisibility();
  }

  function returnToMainMenu() {
    drone.firing = false;
    audio.updateBeam(false);
    setupVaultEntities();
    drone.x = ARENA.cx;
    drone.y = FLOOR_Y - drone.hh;
    openMenuView('main');
  }

  function showStageComplete(stageNum) {
    state = 'stagecomplete';
    drone.firing = false;
    audio.updateBeam(false);
    const totalKilns = kilnZones.length;
    const regKilns = kilnZones.filter((k) => k.state === 'REGULATED').length;
    if (stageNum === 1) {
      ui.stageCompleteEyebrow.textContent = 'STAGE 1 STABILIZED';
      ui.stageCompleteTitle.textContent = 'STAGE 1 COMPLETE';
      ui.stageCompleteSub.textContent = 'All kiln zones regulated with fragile cores safe. Ready for Thermal Labyrinth?';
      ui.btnNextStage.textContent = 'NEXT STAGE';
      ui.btnNextStage.dataset.action = 'stage2';
    } else {
      ui.stageCompleteEyebrow.textContent = 'ALL VAULTS SECURED';
      ui.stageCompleteTitle.textContent = 'VAULT CLEARED!';
      ui.stageCompleteSub.textContent = 'You mastered both Cryogenic Storage Vaults and stabilized every pyrometer circuit.';
      ui.btnNextStage.textContent = 'PLAY AGAIN';
      ui.btnNextStage.dataset.action = 'restart';
    }
    ui.scScore.textContent = String(Math.floor(score));
    ui.scKilns.textContent = `${regKilns}/${totalKilns}`;
    if (Math.floor(score) > bestScore) {
      bestScore = Math.floor(score);
      localStorage.setItem(STORAGE_KEY, String(bestScore));
      ui.titleBestScore.textContent = String(bestScore).padStart(5, '0');
    }
    setOverlayVisibility();
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      audio.updateBeam(false);
      setOverlayVisibility();
    } else if (state === 'paused') {
      state = 'playing';
      setOverlayVisibility();
    }
  }

  function triggerGameOver() {
    state = 'gameover';
    drone.firing = false;
    audio.updateBeam(false);
    const finalScore = Math.floor(score);
    if (finalScore > bestScore) {
      bestScore = finalScore;
      localStorage.setItem(STORAGE_KEY, String(bestScore));
    }
    ui.titleBestScore.textContent = String(bestScore).padStart(5, '0');
    ui.statScore.textContent = String(finalScore);
    ui.statBest.textContent = String(bestScore);
    ui.statCycle.textContent = String(cycle);
    ui.statSealed.textContent = String(sealedCount);
    setOverlayVisibility();
  }

  function toggleMute() {
    audio.unlock();
    settings.sfx = !settings.sfx;
    audio.setMuted(!settings.sfx);
    saveSettings();
    syncSettingsUI();
  }

  // ---------------------------------------------------------------------------
  // Update Loop
  // ---------------------------------------------------------------------------
  function updateAmbientTitle(dt) {
    elapsed += dt;
    // Gentle autonomous figure-eight drone patrol inside the clear arena
    const targetX = ARENA.cx + Math.cos(elapsed * 0.55) * 230;
    const targetY = ARENA.cy + Math.sin(elapsed * 1.1) * 125;
    const dx = targetX - drone.x;
    const dy = targetY - drone.y;
    drone.x += dx * dt * 2.2;
    drone.y += dy * dt * 2.2;
    drone.angle = Math.atan2(dy, dx);
    drone.thrusterPhase += dt * 10;
    drone.walkPhase += dt * 7.5;
    drone.stepTimer -= dt;
    if (drone.stepTimer <= 0) {
      drone.stepTimer = 0.28;
      drone.stepSide *= -1;
      const perpX = -Math.sin(drone.angle) * 6 * drone.stepSide;
      const perpY = Math.cos(drone.angle) * 6 * drone.stepSide;
      footprints.push({
        x: drone.x + perpX,
        y: drone.y + perpY,
        angle: drone.angle,
        life: 1.8,
        maxLife: 1.8,
      });
    }
    updateFootprints(dt);

    for (const p of pods) {
      p.pulsePhase += dt * 2.2;
    }
    for (const rp of refillPads) {
      rp.phase += dt * 1.8;
    }
    updateFrostMotes(dt);
    updateVentVapor(dt);
  }

  function updateVentVapor(dt) {
    if (machineVents.length > 0 && Math.random() < dt * 7.5 && ventVapor.length < 36) {
      const v = machineVents[Math.floor(Math.random() * machineVents.length)];
      ventVapor.push({
        x: v.x,
        y: v.y + (Math.random() - 0.5) * 16,
        vx: v.dirX * (22 + Math.random() * 24),
        vy: (Math.random() - 0.5) * 12,
        r: 8 + Math.random() * 9,
        life: 1.5 + Math.random() * 0.9,
        maxLife: 2.4,
      });
    }
    for (let i = ventVapor.length - 1; i >= 0; i--) {
      const puff = ventVapor[i];
      puff.life -= dt;
      if (puff.life <= 0) {
        ventVapor.splice(i, 1);
        continue;
      }
      puff.x += puff.vx * dt;
      puff.y += puff.vy * dt;
      puff.vx *= Math.exp(-1.1 * dt);
      puff.r += dt * 14;
    }
  }

  function updateFootprints(dt) {
    for (let i = footprints.length - 1; i >= 0; i--) {
      footprints[i].life -= dt;
      if (footprints[i].life <= 0) {
        footprints.splice(i, 1);
      }
    }
  }

  function updateFrostMotes(dt) {
    for (const m of frostMotes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.twinkle += dt * 2.5;
      if (m.y > WORLD_H + 10) {
        m.y = -10;
        m.x = Math.random() * WORLD_W;
      }
      if (m.x < -10) m.x = WORLD_W + 10;
      if (m.x > WORLD_W + 10) m.x = -10;
    }
  }

  function update(dt) {
    if (state === 'title') {
      updateAmbientTitle(dt);
      return;
    }
    if (state !== 'playing') return;

    elapsed += dt;
    cycleTimer += dt;
    drone.thrusterPhase += dt * 14;

    if (bannerTimer > 0) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) {
        ui.cycleBanner.classList.remove('show');
      }
    }

    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
      if (shakeTime === 0) shakeMag = 0;
    }

    if (transitionAlpha > 0) {
      transitionAlpha = Math.max(0, transitionAlpha - dt * 1.8);
    }

    // Cycle progression
    if (cycleTimer >= CONFIG.cycleDuration) {
      cycleTimer -= CONFIG.cycleDuration;
      cycle += 1;
      const aliveCount = pods.filter((p) => !p.lost).length;
      const bonus = aliveCount * 100;
      score += bonus;
      drone.coolant = drone.maxCoolant;
      audio.playCycleUp();
      showCycleBanner(`CYCLE ${String(cycle).padStart(2, '0')}  +${bonus}`);
    }

    // Smooth platformer horizontal movement (left / right)
    const moveLeft = input.keys.has('KeyA') || input.keys.has('ArrowLeft');
    const moveRight = input.keys.has('KeyD') || input.keys.has('ArrowRight');
    const jumpHeld = input.keys.has('KeyW') || input.keys.has('ArrowUp') || input.keys.has('Space');
    const dropHeld = input.keys.has('KeyS') || input.keys.has('ArrowDown');

    let mx = 0;
    if (moveLeft) mx -= 1;
    if (moveRight) mx += 1;

    if (mx !== 0) {
      drone.facing = mx;
      const accel = drone.grounded ? CONFIG.droneAccel : CONFIG.droneAirAccel;
      drone.vx += mx * accel * dt;
    } else {
      const drag = drone.grounded ? CONFIG.droneGroundDrag : CONFIG.droneAirDrag;
      drone.vx *= Math.exp(-drag * dt);
      if (Math.abs(drone.vx) < 4) drone.vx = 0;
    }
    drone.vx = clamp(drone.vx, -CONFIG.droneMaxSpeed, CONFIG.droneMaxSpeed);

    // Coyote time & jump buffer for crisp, forgiving jumps
    if (drone.grounded) {
      drone.coyoteTimer = CONFIG.coyoteTime;
    } else {
      drone.coyoteTimer = Math.max(0, drone.coyoteTimer - dt);
    }
    if (drone.jumpBufferTimer > 0) {
      drone.jumpBufferTimer = Math.max(0, drone.jumpBufferTimer - dt);
    }
    if (dropHeld) {
      drone.dropTimer = 0.18;
    } else if (drone.dropTimer > 0) {
      drone.dropTimer = Math.max(0, drone.dropTimer - dt);
    }

    if (drone.jumpBufferTimer > 0 && drone.coyoteTimer > 0) {
      drone.vy = CONFIG.jumpVelocity;
      drone.grounded = false;
      drone.coyoteTimer = 0;
      drone.jumpBufferTimer = 0;
      audio.playTone({ freq: 240, endFreq: 520, duration: 0.11, type: 'triangle', volume: 0.055 });
      spawnBurst(drone.x, drone.y + drone.hh, 7, '#a8f4ff', 75, 0.28, 2.4);
    }

    // Variable jump height when releasing jump early
    if (!jumpHeld && drone.vy < -180) {
      drone.vy += CONFIG.gravity * 1.45 * dt;
    } else {
      drone.vy += CONFIG.gravity * dt;
    }
    drone.vy = Math.min(drone.vy, 760);

    // --- Horizontal axis move & solid container / wall collisions ---
    drone.x += drone.vx * dt;
    const minX = ARENA.x + drone.hw + 4;
    const maxX = ARENA.right - drone.hw - 4;
    if (drone.x < minX) { drone.x = minX; drone.vx = 0; }
    if (drone.x > maxX) { drone.x = maxX; drone.vx = 0; }

    for (const c of CONTAINERS) {
      const overlapY = drone.y + drone.hh > c.y + 3 && drone.y - drone.hh < c.y + c.h - 3;
      const overlapX = drone.x + drone.hw > c.x && drone.x - drone.hw < c.x + c.w;
      if (overlapX && overlapY) {
        if (drone.vx > 0) {
          drone.x = c.x - drone.hw;
          drone.vx = 0;
        } else if (drone.vx < 0) {
          drone.x = c.x + c.w + drone.hw;
          drone.vx = 0;
        }
      }
    }

    // --- Vertical axis move & floor / container / one-way platform collisions ---
    const prevBottom = drone.y + drone.hh;
    drone.y += drone.vy * dt;
    drone.grounded = false;

    // Ceiling clamp
    if (drone.y - drone.hh < ARENA.y + 4) {
      drone.y = ARENA.y + drone.hh + 4;
      if (drone.vy < 0) drone.vy = 0;
    }

    // Floor clamp
    if (drone.y + drone.hh >= FLOOR_Y) {
      drone.y = FLOOR_Y - drone.hh;
      drone.vy = 0;
      drone.grounded = true;
    }

    // Solid containers (top & bottom faces)
    for (const c of CONTAINERS) {
      const overlapX = drone.x + drone.hw - 2 > c.x && drone.x - drone.hw + 2 < c.x + c.w;
      if (!overlapX) continue;
      if (drone.vy >= 0 && prevBottom <= c.y + 10 && drone.y + drone.hh >= c.y) {
        drone.y = c.y - drone.hh;
        drone.vy = 0;
        drone.grounded = true;
      } else if (drone.vy < 0 && drone.y - drone.hh <= c.y + c.h && prevBottom > c.y + c.h) {
        drone.y = c.y + c.h + drone.hh;
        drone.vy = 0;
      }
    }

    // One-way frozen & metallic platforms (land cleanly from above)
    if (drone.vy >= 0 && drone.dropTimer <= 0) {
      for (const p of PLATFORMS) {
        const withinX = drone.x + drone.hw - 2 > p.x && drone.x - drone.hw + 2 < p.x + p.w;
        if (withinX && prevBottom <= p.y + 10 && drone.y + drone.hh >= p.y) {
          drone.y = p.y - drone.hh;
          drone.vy = 0;
          drone.grounded = true;
        }
      }
      // Solid or cracking brittle frost fractures also support weight until they shatter
      for (const f of frostFractures) {
        if (f.state === 'broken') continue;
        const withinX = drone.x + drone.hw - 2 > f.x && drone.x - drone.hw + 2 < f.x + f.w;
        if (withinX && prevBottom <= f.y + 10 && drone.y + drone.hh >= f.y) {
          drone.y = f.y - drone.hh;
          drone.vy = 0;
          drone.grounded = true;
          if (f.state === 'solid') {
            f.state = 'cracking';
            f.timer = 0.55;
            audio.playTone({ freq: 880, endFreq: 420, duration: 0.08, type: 'triangle', volume: 0.05 });
          } else if (f.state === 'cracking') {
            // Standing directly on it speeds up fracture
            f.timer -= dt * 0.65;
          }
        }
      }
    }

    // Update angled bumper hit flashes & launched rebounding filaments
    for (const b of angledBumpers) {
      b.hitFlash = Math.max(0, b.hitFlash - dt * 5);
    }
    for (let i = launchedFilaments.length - 1; i >= 0; i--) {
      const lf = launchedFilaments[i];
      lf.life -= dt;
      if (lf.life <= 0) {
        launchedFilaments.splice(i, 1);
        continue;
      }
      lf.trail.push({ x: lf.x, y: lf.y });
      if (lf.trail.length > 22) lf.trail.shift();

      lf.x += lf.vx * dt;
      lf.y += lf.vy * dt;

      // Arena wall soft reflection
      if (lf.x < ARENA.x + 8) { lf.x = ARENA.x + 8; lf.vx = Math.abs(lf.vx); lf.bounces++; }
      if (lf.x > ARENA.right - 8) { lf.x = ARENA.right - 8; lf.vx = -Math.abs(lf.vx); lf.bounces++; }
      if (lf.y < ARENA.y + 8) { lf.y = ARENA.y + 8; lf.vy = Math.abs(lf.vy); lf.bounces++; }
      if (lf.y > FLOOR_Y - 8) { lf.y = FLOOR_Y - 8; lf.vy = -Math.abs(lf.vy); lf.bounces++; }

      // Exact vector reflection off angled bumper walls
      for (const b of angledBumpers) {
        const bx = b.x2 - b.x1;
        const by = b.y2 - b.y1;
        const lenSq = bx * bx + by * by || 1;
        const t = clamp(((lf.x - b.x1) * bx + (lf.y - b.y1) * by) / lenSq, 0, 1);
        const cx = b.x1 + t * bx;
        const cy = b.y1 + t * by;
        const dx = lf.x - cx;
        const dy = lf.y - cy;
        const d = Math.hypot(dx, dy);
        if (d < 10 && lf.bounceCooldown <= 0) {
          const nx = dx / (d || 1);
          const ny = dy / (d || 1);
          const dot = lf.vx * nx + lf.vy * ny;
          lf.vx = lf.vx - 2 * dot * nx;
          lf.vy = lf.vy - 2 * dot * ny;
          lf.x = cx + nx * 11;
          lf.y = cy + ny * 11;
          lf.bounces += 1;
          lf.bounceCooldown = 0.06;
          b.hitFlash = 1;
          audio.playBumperBounce(lf.bounces);
          spawnBurst(cx, cy, 8, lf.color, 110, 0.3, 2.8);
        }
      }
      if (lf.bounceCooldown > 0) lf.bounceCooldown -= dt;

      // Check collision with matching or mismatched receiver dishes
      for (const target of pyrometerArray) {
        if (dist(lf.x, lf.y, target.rx, target.ry) <= 18) {
          if (!target.matched && lf.color === target.color) {
            target.matched = true;
            target.frostValue = target.targetValue;
            const bonus = lf.bounces > 0 ? lf.bounces * 100 : 0;
            score += 250 + bonus;
            audio.playSeal();
            spawnBurst(target.rx, target.ry, 22, target.color, 160, 0.5, 3.6);
            addFloatingText(
              target.rx - 22,
              target.ry - 20,
              bonus > 0 ? `BANK +${250 + bonus}` : 'MATCHED +250',
              target.color
            );
            if (!pyrometerSynced && pyrometerArray.every((p) => p.matched)) {
              pyrometerSynced = true;
              score += 500;
              audio.playCycleUp();
              showCycleBanner('PYROMETER SYNC +500');
            }
          } else if (lf.color !== target.color) {
            target.mismatchFlash = 1;
            triggerShake(4, 0.12);
            audio.playTone({ freq: 180, endFreq: 110, duration: 0.14, type: 'sawtooth', volume: 0.06 });
            spawnBurst(target.rx, target.ry, 14, '#ff4261', 135, 0.38, 3.0);
            addFloatingText(target.rx - 22, target.ry - 20, 'MISMATCH!', '#ff4261');
          }
          launchedFilaments.splice(i, 1);
          break;
        }
      }
    }

    // Update kiln zones: individual heating, cooling, overheat, activation & pyrometer-circuit regulation
    for (const k of kilnZones) {
      const kcx = k.x + k.w * 0.5;
      const kcy = k.y + k.h * 0.5;
      const circuit = pyrometerArray.find((ch) => ch.id === k.channelId);
      const circuitMatched = Boolean(circuit && circuit.matched) || pyrometerSynced;
      const beamHitting = drone.firing && dist(drone.x, drone.y, kcx, kcy) <= CONFIG.beamRange + 60 &&
        Math.abs(angleDiff(drone.angle, Math.atan2(kcy - drone.y, kcx - drone.x))) <= CONFIG.beamHalfAngle + 0.25;

      if (circuitMatched) {
        // Matched pyrometer filament circuit actively regulates the kiln down to safe temperature
        const targetTemp = 150;
        k.temp = Math.max(targetTemp, k.temp - (beamHitting ? 240 : 105) * dt);
        k.active = false;
        k.state = 'REGULATED';
      } else if (beamHitting) {
        k.temp = Math.max(k.minTemp, k.temp - 210 * dt);
        k.state = 'COOLING';
        if (Math.random() < 0.3) {
          spawnBurst(kcx + (Math.random() - 0.5) * k.w * 0.7, k.y, 1, '#a8f8ff', 75, 0.3, 2.6);
        }
        if (k.active && k.temp <= 180) {
          k.active = false;
          k.state = 'IDLE';
          k.cooldown = 10 + Math.random() * 6;
          score += 150;
          audio.playSeal();
          addFloatingText(kcx, k.y - 34, `${k.id} IDLE +150`, '#7bf0ff');
        }
      } else if (k.active) {
        k.temp = Math.min(k.maxTemp, k.temp + (16 + cycle * 3) * dt);
        k.state = k.temp >= 800 ? 'OVERHEAT' : 'ACTIVE';
        if (Math.random() < (k.state === 'OVERHEAT' ? 0.35 : 0.14)) {
          particles.push({
            x: k.x + 12 + Math.random() * (k.w - 24),
            y: k.y,
            vx: (Math.random() - 0.5) * 20,
            vy: -32 - Math.random() * 38,
            life: 0.45,
            maxLife: 0.45,
            size: 2.2 + Math.random() * 2,
            color: k.state === 'OVERHEAT' ? '#ff4261' : '#ff9c3a',
            drag: 0.8,
          });
        }
      } else {
        k.state = 'IDLE';
        if (k.cooldown > 0) {
          k.cooldown -= dt;
        } else {
          k.active = true;
          k.temp = 340;
          k.state = 'ACTIVE';
          audio.playKilnActivate();
        }
      }
    }

    // Update fragile storage cores (excessive kiln heat pushes past limitTemp and causes damage)
    for (const sc of storageCores) {
      if (sc.shattered) continue;
      if (sc.alertTimer > 0) sc.alertTimer -= dt;

      const kiln = kilnZones.find((k) => k.id === sc.kilnId);
      const beamCooling = drone.firing && dist(drone.x, drone.y, sc.x, sc.y) <= CONFIG.beamRange + sc.r + 16 &&
        Math.abs(angleDiff(drone.angle, Math.atan2(sc.y - drone.y, sc.x - drone.x))) <= CONFIG.beamHalfAngle + 0.25;

      if (beamCooling) {
        sc.temp = Math.max(sc.safeTemp, sc.temp - 48 * dt);
        sc.integrity = Math.min(100, sc.integrity + 8 * dt);
      } else if (kiln && (kiln.state === 'ACTIVE' || kiln.state === 'OVERHEAT')) {
        const heatRate = kiln.state === 'OVERHEAT' ? 18 : 8.5;
        sc.temp = Math.min(40, sc.temp + heatRate * dt);
      } else if (kiln && (kiln.state === 'REGULATED' || kiln.state === 'IDLE')) {
        sc.temp = Math.max(sc.safeTemp, sc.temp - 12 * dt);
      }

      // Over-limit thermal damage
      if (sc.temp > sc.limitTemp) {
        const excess = (sc.temp - sc.limitTemp) / 40;
        sc.integrity = Math.max(0, sc.integrity - (7 + excess * 10) * dt);
        sc.damaged = true;
        if (sc.alertTimer <= 0) {
          sc.alertTimer = 1.4;
          audio.playPodCritical();
          spawnBurst(sc.x, sc.y, 4, '#ff4261', 65, 0.3, 2.5);
        }
        if (sc.integrity <= 0) {
          sc.shattered = true;
          triggerShake(10, 0.35);
          audio.playPodLost();
          spawnBurst(sc.x, sc.y, 28, '#ff4261', 180, 0.65, 4.2);
          spawnBurst(sc.x, sc.y, 14, '#a8f8ff', 120, 0.5, 3.0);
          addFloatingText(sc.x, sc.y - 26, `${sc.id} SHATTERED!`, '#ff4261');
        }
      } else {
        sc.damaged = sc.integrity < 70;
      }
    }

    // Check Stage 1 & Stage 2 completion: all kiln zones regulated & no fragile core overheated/shattered
    if (state === 'playing' && kilnZones.length > 0 && storageCores.length > 0) {
      const allKilnsRegulated = kilnZones.every((k) => k.state === 'REGULATED');
      const allCoresSafe = storageCores.every((c) => !c.shattered && c.temp <= c.limitTemp);
      if (currentStage === 1 && !stage1Completed && allKilnsRegulated && allCoresSafe) {
        stage1Completed = true;
        score += 750;
        audio.playStageComplete();
        spawnBurst(ARENA.cx, ARENA.cy, 36, '#69ff9c', 220, 0.75, 4.2);
        spawnBurst(ARENA.cx, ARENA.cy, 24, '#54e8ff', 180, 0.65, 3.6);
        showStageComplete(1);
        return;
      }
      if (currentStage === 2 && allKilnsRegulated && allCoresSafe && pyrometerArray.every((p) => p.matched)) {
        score += 1200;
        audio.playStageComplete();
        spawnBurst(ARENA.cx, ARENA.cy, 48, '#69ff9c', 260, 0.85, 4.5);
        showStageComplete(2);
        return;
      }
    }

    // Update brittle frost fractures (crack on proximity, shatter, then re-freeze)
    for (const f of frostFractures) {
      const fcx = f.x + f.w * 0.5;
      const fcy = f.y + f.h * 0.5;
      const playerDist = dist(drone.x, drone.y + drone.hh * 0.4, fcx, fcy);

      if (f.state === 'solid') {
        f.regrow = Math.min(1, f.regrow + dt * 3);
        if (playerDist < f.w * 0.5 + 36 && Math.abs(drone.y - fcy) < 58) {
          f.state = 'cracking';
          f.timer = 0.72;
          audio.playTone({ freq: 980, endFreq: 520, duration: 0.07, type: 'triangle', volume: 0.045 });
        }
      } else if (f.state === 'cracking') {
        f.timer -= dt;
        f.crackLevel = clamp(1 - f.timer / 0.72, 0, 1);
        f.shake = Math.sin(elapsed * 58) * (1.5 + f.crackLevel * 2.5);
        if (Math.random() < 0.35) {
          particles.push({
            x: f.x + Math.random() * f.w,
            y: f.y + f.h,
            vx: (Math.random() - 0.5) * 45,
            vy: 40 + Math.random() * 65,
            life: 0.35,
            maxLife: 0.35,
            size: 2.2 + Math.random() * 2,
            color: '#c8f8ff',
            drag: 0.6,
          });
        }
        if (f.timer <= 0) {
          f.state = 'broken';
          f.timer = 4.2;
          f.shake = 0;
          f.crackLevel = 0;
          triggerShake(4, 0.14);
          audio.playTone({ freq: 620, endFreq: 160, duration: 0.18, type: 'sawtooth', volume: 0.065 });
          spawnBurst(fcx, fcy, 20, '#b8f4ff', 140, 0.5, 3.6);
          addFloatingText(fcx, f.y - 14, 'CRACK!', '#a6f4ff');
        }
      } else if (f.state === 'broken') {
        f.timer -= dt;
        if (f.timer <= 0) {
          f.state = 'solid';
          f.regrow = 0;
          spawnBurst(fcx, fcy, 8, '#78e8ff', 60, 0.35, 2.5);
        }
      }
    }

    // Dangerous ice cube patrols & hazard collision
    if (drone.invulnTimer > 0) {
      drone.invulnTimer = Math.max(0, drone.invulnTimer - dt);
    }
    for (const ic of iceCubes) {
      ic.phase += dt * 4.2;
      ic.x += ic.speed * ic.dir * dt;
      if (ic.x <= ic.minX) {
        ic.x = ic.minX;
        ic.dir = 1;
      } else if (ic.x + ic.w >= ic.maxX) {
        ic.x = ic.maxX - ic.w;
        ic.dir = -1;
      }

      if (drone.invulnTimer <= 0) {
        const hitX = drone.x + drone.hw - 3 > ic.x + 2 && drone.x - drone.hw + 3 < ic.x + ic.w - 2;
        const hitY = drone.y + drone.hh - 2 > ic.y + 3 && drone.y - drone.hh + 3 < ic.y + ic.h - 2;
        if (hitX && hitY) {
          drone.invulnTimer = 1.25;
          drone.suitIntegrity -= 1;
          const knockDir = drone.x < ic.x + ic.w * 0.5 ? -1 : 1;
          drone.vx = knockDir * 290;
          drone.vy = -340;
          drone.grounded = false;
          triggerShake(10, 0.3);
          audio.playPodLost();
          spawnBurst(drone.x, drone.y, 18, '#ff4d6d', 170, 0.45, 3.6);
          addFloatingText(drone.x, drone.y - 26, 'ICE HIT!', '#ff6b81');
          if (drone.suitIntegrity <= 0) {
            triggerGameOver();
            return;
          }
        }
      }
    }

    // Aiming (mouse or facing direction)
    if (input.useMouseAim && elapsed - input.lastMouseMove < 6) {
      const targetAngle = Math.atan2(input.mouseY - drone.y, input.mouseX - drone.x);
      drone.angle += angleDiff(drone.angle, targetAngle) * Math.min(1, dt * 18);
    } else {
      const targetAngle = drone.facing === 1 ? 0 : Math.PI;
      drone.angle += angleDiff(drone.angle, targetAngle) * Math.min(1, dt * 16);
    }

    // Refill pad check
    drone.onPad = false;
    for (const rp of refillPads) {
      rp.phase += dt * 2.2;
      if (dist(drone.x, drone.y, rp.x, rp.y) <= rp.r + 16) {
        drone.onPad = true;
      }
    }

    // Pulse cooldown
    if (drone.pulseCooldown > 0) {
      drone.pulseCooldown = Math.max(0, drone.pulseCooldown - dt);
    }

    // Cryo-beam firing logic & lance recoil
    const wantsFire = input.mouseDown || input.keys.has('Space');
    if (wantsFire && drone.coolant > 1.5) {
      drone.firing = true;
      drone.recoil = Math.min(1, drone.recoil + dt * 16);
      drone.coolant = Math.max(0, drone.coolant - CONFIG.beamCoolantDrain * dt);
      applyBeamEffects(dt);
    } else {
      drone.firing = false;
      drone.recoil = Math.max(0, drone.recoil - dt * 10);
      const regen = drone.onPad ? CONFIG.padCoolantRegen : CONFIG.coolantRegen;
      drone.coolant = Math.min(drone.maxCoolant, drone.coolant + regen * dt);
    }
    if (drone.firing && drone.onPad) {
      drone.coolant = Math.min(drone.maxCoolant, drone.coolant + CONFIG.padCoolantRegen * 0.45 * dt);
    }
    audio.updateBeam(drone.firing);

    // Explorer stride animation & subtle icy footprints
    const moveSpeed = Math.hypot(drone.vx, drone.vy);
    if (moveSpeed > 25) {
      drone.walkPhase += (moveSpeed / 52) * dt * 2.2;
      drone.stepTimer -= dt;
      if (drone.stepTimer <= 0) {
        drone.stepTimer = clamp(0.36 - moveSpeed * 0.00055, 0.16, 0.34);
        drone.stepSide *= -1;
        const moveAng = Math.atan2(drone.vy, drone.vx);
        const perpX = -Math.sin(moveAng) * 6.5 * drone.stepSide;
        const perpY = Math.cos(moveAng) * 6.5 * drone.stepSide;
        footprints.push({
          x: drone.x + perpX,
          y: drone.y + perpY,
          angle: moveAng,
          life: 2.0,
          maxLife: 2.0,
        });
        if (footprints.length > 26) footprints.shift();
        audio.playFootstep();
      }
    }
    updateFootprints(dt);

    // Subtle backpack LN2 vent mist while exploring fast
    if (moveSpeed > 80 && Math.random() < 0.25) {
      particles.push({
        x: drone.x - Math.cos(drone.angle) * 12 + (Math.random() - 0.5) * 8,
        y: drone.y - Math.sin(drone.angle) * 12 + (Math.random() - 0.5) * 8,
        vx: -drone.vx * 0.12 + (Math.random() - 0.5) * 14,
        vy: -drone.vy * 0.12 + (Math.random() - 0.5) * 14,
        life: 0.34,
        maxLife: 0.34,
        size: 2.0 + Math.random() * 1.8,
        color: drone.onPad ? '#98ffff' : '#6ae2ff',
        drag: 2.2,
      });
    }

    // Spawn thermal breaches
    const maxBreaches = Math.min(7, CONFIG.maxBreachesBase + Math.floor((cycle - 1) * 0.8));
    breachSpawnTimer -= dt;
    if (breachSpawnTimer <= 0 && breaches.length < maxBreaches) {
      spawnBreach();
      const baseInterval = Math.max(2.9, 6.4 - (cycle - 1) * 0.5) * DIFFICULTY_PROFILES[settings.difficulty].spawnMult;
      breachSpawnTimer = baseInterval * (0.8 + Math.random() * 0.45);
    }

    // Spawn heat wisps in cycle 2+
    if (cycle >= 2) {
      wispSpawnTimer -= dt;
      if (wispSpawnTimer <= 0 && wisps.length < Math.min(6, 1 + cycle)) {
        const src = breaches.length > 0 ? breaches[Math.floor(Math.random() * breaches.length)] : null;
        spawnWisp(src);
        wispSpawnTimer = Math.max(3.6, 8.2 - cycle * 0.55);
      }
    }

    // Spawn bonus cryo cells
    cellSpawnTimer -= dt;
    if (cellSpawnTimer <= 0) {
      spawnCryoCell();
      cellSpawnTimer = 14 + Math.random() * 6;
    }

    // Update cryo cells
    for (let i = cryoCells.length - 1; i >= 0; i--) {
      const c = cryoCells[i];
      c.phase += dt * 4;
      c.life -= dt;
      if (dist(drone.x, drone.y, c.x, c.y) < CONFIG.droneRadius + c.r + 8) {
        drone.coolant = drone.maxCoolant;
        score += 120;
        audio.playPickup();
        spawnBurst(c.x, c.y, 18, '#7af5ff', 140, 0.5, 3.2);
        addFloatingText(c.x, c.y - 16, 'LN₂ +120', '#9ef4ff');
        cryoCells.splice(i, 1);
      } else if (c.life <= 0) {
        cryoCells.splice(i, 1);
      }
    }

    // Update thermal breaches & heat nearby pods
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      b.phase += dt * 5.2;
      b.hitFlash = Math.max(0, b.hitFlash - dt * 4);
      b.sparkTimer -= dt;

      if (b.sparkTimer <= 0) {
        b.sparkTimer = 0.11;
        particles.push({
          x: b.x + (Math.random() - 0.5) * 24,
          y: b.y + (Math.random() - 0.5) * 18,
          vx: (Math.random() - 0.5) * 32,
          vy: -28 - Math.random() * 44,
          life: 0.45,
          maxLife: 0.45,
          size: 2.2 + Math.random() * 2.5,
          color: Math.random() < 0.5 ? '#ff9838' : '#ff5247',
          drag: 1.0,
        });
      }

      // Radiate heat onto nearby cryo-pods
      for (const pod of pods) {
        if (pod.lost) continue;
        const d = dist(b.x, b.y, pod.x, pod.y);
        if (d < CONFIG.breachHeatRange) {
          const factor = 1 - d / CONFIG.breachHeatRange;
          pod.heat = Math.min(1, pod.heat + b.heatOutput * factor * factor * 1.45 * dt);
        }
      }
    }

    // Update heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      w.phase += dt * 7;
      w.hitFlash = Math.max(0, w.hitFlash - dt * 5);

      let target = pods.find((p) => p.label === w.targetLabel && !p.lost);
      if (!target) {
        const alive = pods.filter((p) => !p.lost);
        if (alive.length > 0) {
          target = alive[Math.floor(Math.random() * alive.length)];
          w.targetLabel = target.label;
        }
      }

      if (target) {
        const dx = target.x - w.x;
        const dy = target.y - w.y;
        const d = Math.hypot(dx, dy) || 1;
        const stopDist = target.r + w.r + 12;
        if (d > stopDist) {
          w.vx = lerp(w.vx, (dx / d) * w.speed, dt * 4);
          w.vy = lerp(w.vy, (dy / d) * w.speed, dt * 4);
          w.x += w.vx * dt;
          w.y += w.vy * dt;
        } else {
          // Orbit and warm the pod
          w.x += (-dy / d) * 35 * dt;
          w.y += (dx / d) * 35 * dt;
          target.heat = Math.min(1, target.heat + 0.085 * dt);
        }
      }
    }

    // Update cryo-pods
    let alivePods = 0;
    let criticalFound = false;
    for (const pod of pods) {
      pod.pulsePhase += dt * (pod.heat > CONFIG.criticalThreshold ? 9 : 2.8);
      pod.frostGlow = Math.max(0, pod.frostGlow - dt * 2.5);

      if (pod.lost) continue;
      alivePods++;

      const ambientDrift = CONFIG.ambientDriftBase * DIFFICULTY_PROFILES[settings.difficulty].driftMult * (1 + (cycle - 1) * 0.16);
      pod.heat = Math.min(1, pod.heat + ambientDrift * dt);

      if (pod.heat >= CONFIG.criticalThreshold) {
        criticalFound = true;
      }

      if (pod.heat >= 1) {
        pod.lost = true;
        alivePods--;
        audio.playPodLost();
        triggerShake(12, 0.45);
        spawnBurst(pod.x, pod.y, 40, '#ff4d6d', 220, 0.85, 5);
        spawnBurst(pod.x, pod.y, 20, '#d8f6ff', 140, 0.7, 3.8);
        addFloatingText(pod.x, pod.y - 36, 'POD BREACHED!', '#ff4d6d');
      }
    }

    if (criticalFound) {
      audio.playPodCritical();
    }

    if (alivePods <= 0) {
      triggerGameOver();
      return;
    }

    // Update particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    // Update shockwaves
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const s = shockwaves[i];
      s.life -= dt;
      if (s.life <= 0) {
        shockwaves.splice(i, 1);
        continue;
      }
      const progress = 1 - s.life / s.maxLife;
      s.r = lerp(18, s.maxR, 1 - Math.pow(1 - progress, 3));
    }

    // Update floating texts
    for (let i = floatingTexts.length - 1; i >= 0; i--) {
      const t = floatingTexts[i];
      t.life -= dt;
      t.y -= 32 * dt;
      if (t.life <= 0) {
        floatingTexts.splice(i, 1);
      }
    }

    updateFrostMotes(dt);
    updateVentVapor(dt);

    // Passive score trickles while keeping pods alive
    score += dt * alivePods * 0.8;

    // Periodic HUD sync
    if (elapsed - lastHudSync > 0.06) {
      syncHud(false);
    }
  }

  function applyBeamEffects(dt) {
    // Emit crisp directional LN2 spray particles from the explorer's lance tip
    const nozzle = getNozzlePos();
    const nozzleX = nozzle.x;
    const nozzleY = nozzle.y;

    for (let i = 0; i < 3; i++) {
      const spread = (Math.random() - 0.5) * CONFIG.beamHalfAngle * 1.8;
      const a = drone.angle + spread;
      const spd = 330 + Math.random() * 210;
      particles.push({
        x: nozzleX,
        y: nozzleY,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.36 + Math.random() * 0.16,
        maxLife: 0.5,
        size: 3 + Math.random() * 3.8,
        color: Math.random() < 0.35 ? '#e6fdff' : '#58e8ff',
        drag: 1.8,
      });
    }

    const inCone = (tx, ty, targetRadius) => {
      const d = dist(drone.x, drone.y, tx, ty);
      if (d > CONFIG.beamRange + targetRadius) return false;
      const a = Math.atan2(ty - drone.y, tx - drone.x);
      return Math.abs(angleDiff(drone.angle, a)) <= CONFIG.beamHalfAngle + Math.atan2(targetRadius, Math.max(24, d));
    };

    // Cool pods
    for (const pod of pods) {
      if (pod.lost) continue;
      if (inCone(pod.x, pod.y, pod.r)) {
        pod.heat = Math.max(0, pod.heat - 0.28 * dt);
        pod.frostGlow = Math.min(1, pod.frostGlow + dt * 4);
      }
    }

    // Seal thermal breaches
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      if (inCone(b.x, b.y, b.r)) {
        b.stability -= 1.0 * dt;
        b.hitFlash = 1;
        if (Math.random() < 0.3) {
          spawnBurst(b.x, b.y, 1, '#c8f8ff', 80, 0.3, 2.8);
        }
        if (b.stability <= 0) {
          sealBreach(i);
        }
      }
    }

    // Freeze/dissipate heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      if (inCone(w.x, w.y, w.r)) {
        w.hp -= 1.15 * dt;
        w.hitFlash = 1;
        w.x += Math.cos(drone.angle) * 75 * dt;
        w.y += Math.sin(drone.angle) * 75 * dt;
        if (w.hp <= 0) {
          audio.playWispKill();
          spawnBurst(w.x, w.y, 14, '#7bf0ff', 150, 0.4, 3);
          addFloatingText(w.x, w.y - 12, '+80', '#9ef4ff');
          score += 80;
          wisps.splice(i, 1);
        }
      }
    }
  }

  function syncHud(force) {
    if (!force && elapsed - lastHudSync < 0.05) return;
    lastHudSync = elapsed;

    const alive = pods.filter((p) => !p.lost);
    const avgHeat = alive.length > 0
      ? alive.reduce((sum, p) => sum + p.heat, 0) / alive.length
      : 1;
    const tempC = Math.round(lerp(CONFIG.baseTempC, CONFIG.thawTempC, avgHeat));

    ui.hudCycle.textContent = String(cycle).padStart(2, '0');
    ui.hudScore.textContent = String(Math.floor(score)).padStart(5, '0');
    ui.hudPods.textContent = `${alive.length}/${pods.length}`;
    ui.hudCoolantText.textContent = `${Math.round(drone.coolant)}%`;
    ui.hudCoolantBar.style.width = `${clamp(drone.coolant, 0, 100)}%`;
    ui.hudTempText.textContent = `${tempC}°C`;
    ui.hudTempBar.style.width = `${clamp(avgHeat * 100, 4, 100)}%`;

    if (drone.pulseCooldown <= 0 && drone.coolant >= CONFIG.pulseCost) {
      ui.hudPulseStatus.textContent = 'READY';
      ui.hudPulseStatus.className = 'hud-value-sm ready';
    } else if (drone.pulseCooldown > 0) {
      ui.hudPulseStatus.textContent = `${drone.pulseCooldown.toFixed(1)}s`;
      ui.hudPulseStatus.className = 'hud-value-sm cooling';
    } else {
      ui.hudPulseStatus.textContent = 'LOW LN₂';
      ui.hudPulseStatus.className = 'hud-value-sm cooling';
    }

    // Sync live vault objectives
    if (ui.objectivesPanel) {
      const matchedCount = pyrometerArray.filter((p) => p.matched).length;
      const totalCh = pyrometerArray.length || 4;
      ui.objMatchCount.textContent = `${matchedCount}/${totalCh}`;
      ui.objMatch.classList.toggle('done', matchedCount >= totalCh);

      const regulatedCount = kilnZones.filter((k) => k.state === 'REGULATED').length;
      const totalKilns = kilnZones.length || 3;
      ui.objKilnCount.textContent = `${regulatedCount}/${totalKilns}`;
      ui.objKiln.classList.toggle('done', regulatedCount >= totalKilns);

      const safeCores = storageCores.filter((c) => !c.shattered && c.temp <= c.limitTemp).length;
      const totalCores = storageCores.length || 3;
      ui.objTempCount.textContent = `${safeCores}/${totalCores}`;
      ui.objTemp.classList.toggle('done', safeCores === totalCores);
      ui.objTemp.classList.toggle('warn', safeCores < totalCores);

      const crackingCount = frostFractures.filter((f) => f.state === 'cracking' || f.state === 'broken').length;
      ui.objFrostCount.textContent = crackingCount > 0 ? `${crackingCount} BRK` : 'OK';
      ui.objFrost.classList.toggle('done', crackingCount === 0);
      ui.objFrost.classList.toggle('warn', crackingCount > 0);
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function render() {
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    // Outer edge-to-edge backdrop
    ctx.fillStyle = '#040911';
    ctx.fillRect(0, 0, view.width, view.height);

    ctx.save();
    let sx = 0;
    let sy = 0;
    if (shakeTime > 0) {
      sx = (Math.random() - 0.5) * shakeMag * 2;
      sy = (Math.random() - 0.5) * shakeMag * 2;
    }

    ctx.translate(view.offsetX + sx, view.offsetY + sy);
    ctx.scale(view.scale, view.scale);

    // Static frozen walls, machines & clear floor cache
    if (floorPatternCanvas) {
      ctx.drawImage(floorPatternCanvas, 0, 0);
    }

    drawMachineDynamics();
    drawVentVapor();
    drawMetallicStructures();
    drawAngledBumpers();
    drawPyrometerArray();
    drawLaunchedFilaments();
    drawFrozenPlatforms();
    drawKilnZones();
    drawStorageCores();
    drawFrostFractures();
    drawStorageContainers();
    drawFootprints();
    drawRefillPads();
    drawBreaches();
    drawCryoCells();
    drawPods();
    drawDangerousIceCubes();
    drawExplorerHeadlamp();
    drawBeam();
    drawShockwaves();
    drawWisps();
    drawDrone();
    drawParticles();
    drawFrostMotes();
    drawFloatingTexts();

    // Subtle volumetric overhead light shafts drifting slowly across the frozen vault
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const lx = ARENA.x + 220 + i * 290 + Math.sin(elapsed * 0.35 + i * 1.8) * 35;
      const beamGrad = ctx.createLinearGradient(lx, ARENA.y, lx + 40, FLOOR_Y);
      beamGrad.addColorStop(0, 'rgba(130, 232, 255, 0.08)');
      beamGrad.addColorStop(0.65, 'rgba(84, 210, 255, 0.025)');
      beamGrad.addColorStop(1, 'rgba(84, 210, 255, 0)');
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(lx - 44, ARENA.y);
      ctx.lineTo(lx + 44, ARENA.y);
      ctx.lineTo(lx + 110, FLOOR_Y);
      ctx.lineTo(lx - 20, FLOOR_Y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Subtle icy vignette around outer vault edges (leaves playfield clear)
    const vig = ctx.createRadialGradient(
      ARENA.cx, ARENA.cy, ARENA.h * 0.56,
      ARENA.cx, ARENA.cy, WORLD_W * 0.62
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, 'rgba(2, 7, 14, 0.52)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Smooth cryogenic screen fade transition on game start & stage load
    if (transitionAlpha > 0.01) {
      ctx.fillStyle = `rgba(6, 22, 38, ${transitionAlpha})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    ctx.restore();
  }

  function drawMachineDynamics() {
    // 1. Top spinning chiller exhaust fans
    const fanCenters = [312, 968];
    fanCenters.forEach((fx, idx) => {
      const spin = elapsed * (idx === 0 ? 3.8 : -4.2);
      ctx.save();
      ctx.translate(fx, 57);

      // Subtle cyan fan depth backlight
      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 32);
      glow.addColorStop(0, 'rgba(84, 232, 255, 0.25)');
      glow.addColorStop(1, 'rgba(84, 232, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(spin);
      ctx.fillStyle = '#366080';
      ctx.strokeStyle = 'rgba(155, 238, 255, 0.35)';
      ctx.lineWidth = 1;
      for (let b = 0; b < 5; b++) {
        ctx.rotate((Math.PI * 2) / 5);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(14, -10, 29, -4);
        ctx.lineTo(27, 8);
        ctx.quadraticCurveTo(12, 8, 0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Center hub
      ctx.fillStyle = '#0d2236';
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#6fe6ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    });

    // Top airlock status beacon strip
    const beaconPulse = 0.45 + 0.55 * Math.sin(elapsed * 2.6);
    ctx.fillStyle = `rgba(84, 232, 255, ${0.4 + beaconPulse * 0.45})`;
    ctx.beginPath();
    ctx.roundRect(WORLD_W * 0.5 - 32, 14, 64, 5, 2.5);
    ctx.fill();

    // 2. Left condenser analog pressure dial needles
    const dialYs = [148 + 130, 392 + 130];
    dialYs.forEach((gy, idx) => {
      const gx = 80;
      const needleAngle = Math.PI * 1.15 + Math.sin(elapsed * (1.2 + idx * 0.35) + idx) * 0.48;
      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(needleAngle);
      ctx.strokeStyle = '#ff9c3a';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-3, 0);
      ctx.lineTo(14, 0);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#e6f8ff';
      ctx.beginPath();
      ctx.arc(gx, gy, 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // 3. Right-wall LN2 cylindrical glass tank liquid levels & bubbles
    const tankYs = [148, 392];
    const coolantRatio = clamp(drone.coolant / drone.maxCoolant, 0.25, 1);
    tankYs.forEach((ty, idx) => {
      const tx = WORLD_W - 97;
      const tw = 34;
      const th = 120;
      const ty0 = ty + 24;
      const wave = Math.sin(elapsed * 2.2 + idx * 1.7) * 3;
      const level = clamp((idx === 0 ? 0.8 : coolantRatio * 0.9), 0.22, 0.92);
      const liquidH = th * level + wave;
      const topY = ty0 + th - liquidH;

      ctx.save();
      roundRect(ctx, tx, ty0, tw, th, 12);
      ctx.clip();

      const liqGrad = ctx.createLinearGradient(tx, topY, tx, ty0 + th);
      liqGrad.addColorStop(0, '#a6fbff');
      liqGrad.addColorStop(0.25, '#3fd8fa');
      liqGrad.addColorStop(1, '#126487');
      ctx.fillStyle = liqGrad;
      ctx.fillRect(tx, topY, tw, liquidH + 4);

      // Rising cryo bubbles
      ctx.fillStyle = 'rgba(235, 255, 255, 0.68)';
      for (let b = 0; b < 3; b++) {
        const bp = ((elapsed * (0.45 + b * 0.14) + idx * 0.4 + b * 0.33) % 1);
        const by = ty0 + th - bp * Math.max(12, liquidH - 6);
        const bx = tx + 8 + ((b * 9 + Math.sin(elapsed * 3 + b) * 3) % (tw - 14));
        ctx.beginPath();
        ctx.arc(bx, by, 1.6 + (b % 2), 0, Math.PI * 2);
        ctx.fill();
      }

      // Vertical glass specular streak
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fillRect(tx + 6, ty0, 5, th);
      ctx.restore();
    });

    // 4. Bottom console blinking LED status strip
    for (let i = 0; i < 6; i++) {
      const lx = WORLD_W * 0.5 - 86 + i * 34;
      const on = Math.sin(elapsed * (2.4 + i * 0.7) + i * 1.3) > 0.15;
      ctx.fillStyle = i === 4
        ? (on ? '#ff9c3a' : 'rgba(255, 156, 58, 0.25)')
        : (on ? '#54e8ff' : 'rgba(84, 232, 255, 0.22)');
      ctx.beginPath();
      ctx.arc(lx, 634, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawVentVapor() {
    for (const puff of ventVapor) {
      const alpha = (puff.life / puff.maxLife) * 0.16;
      const g = ctx.createRadialGradient(puff.x, puff.y, 1, puff.x, puff.y, puff.r);
      g.addColorStop(0, `rgba(205, 246, 255, ${alpha})`);
      g.addColorStop(1, 'rgba(155, 228, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(puff.x, puff.y, puff.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawRefillPads() {
    for (const rp of refillPads) {
      const pulse = 0.5 + 0.5 * Math.sin(rp.phase);

      const glow = ctx.createRadialGradient(rp.x, rp.y, 6, rp.x, rp.y, rp.r + 18);
      glow.addColorStop(0, `rgba(84, 232, 255, ${0.22 + pulse * 0.1})`);
      glow.addColorStop(1, 'rgba(84, 232, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r + 18, 0, Math.PI * 2);
      ctx.fill();

      // Outer ring
      ctx.strokeStyle = `rgba(90, 234, 255, ${0.42 + pulse * 0.25})`;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, rp.phase * 0.25, rp.phase * 0.25 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner docking circle
      ctx.fillStyle = 'rgba(10, 36, 56, 0.85)';
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r - 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(140, 245, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = 'rgba(165, 246, 255, 0.85)';
      ctx.font = '700 12px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LN₂', rp.x, rp.y);
    }
  }

  function drawBreaches() {
    for (const b of breaches) {
      const ratio = clamp(b.stability / b.maxStability, 0, 1);
      const pulse = 0.5 + 0.5 * Math.sin(b.phase);

      // Heat shimmer halo
      const heatRadius = 90 + pulse * 18;
      const halo = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, heatRadius);
      halo.addColorStop(0, `rgba(255, 118, 42, ${0.42 + pulse * 0.14})`);
      halo.addColorStop(0.5, 'rgba(255, 72, 42, 0.12)');
      halo.addColorStop(1, 'rgba(255, 72, 42, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(b.x, b.y, heatRadius, 0, Math.PI * 2);
      ctx.fill();

      // Fissure core
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.fillStyle = b.hitFlash > 0.1 ? '#b8f7ff' : '#3a1408';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rad = i % 2 === 0 ? b.r : b.r * 0.62;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = b.hitFlash > 0.1 ? '#8ff4ff' : `rgba(255, 166, 66, ${0.75 + pulse * 0.25})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Glowing molten center
      ctx.fillStyle = b.hitFlash > 0.1 ? '#ffffff' : '#ffaa44';
      ctx.beginPath();
      ctx.arc(0, 0, 8 + pulse * 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Stability gauge ring
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, b.r + 10, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = b.hitFlash > 0.1 ? '#64f0ff' : '#ff7b29';
      ctx.beginPath();
      ctx.arc(0, 0, b.r + 10, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * ratio);
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawPods() {
    for (const pod of pods) {
      const heat = clamp(pod.heat, 0, 1);
      const isCrit = !pod.lost && heat >= CONFIG.criticalThreshold;
      const pulse = 0.5 + 0.5 * Math.sin(pod.pulsePhase);

      let coreColor = '#54e8ff';
      let glowColor = 'rgba(84, 232, 255, 0.34)';
      if (pod.lost) {
        coreColor = '#3a4654';
        glowColor = 'rgba(255, 66, 97, 0.12)';
      } else if (heat > 0.68) {
        coreColor = '#ff4261';
        glowColor = `rgba(255, 66, 97, ${0.35 + pulse * 0.28})`;
      } else if (heat > 0.38) {
        coreColor = '#ffab40';
        glowColor = 'rgba(255, 171, 64, 0.32)';
      }

      // Ambient glow
      const halo = ctx.createRadialGradient(pod.x, pod.y, 10, pod.x, pod.y, pod.r + 30);
      halo.addColorStop(0, glowColor);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pod.x, pod.y, pod.r + 30, 0, Math.PI * 2);
      ctx.fill();

      // Critical warning ring
      if (isCrit) {
        ctx.strokeStyle = `rgba(255, 66, 97, ${0.35 + pulse * 0.55})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, pod.r + 14 + pulse * 7, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Frost cooling flash ring
      if (pod.frostGlow > 0.04 && !pod.lost) {
        ctx.strokeStyle = `rgba(170, 250, 255, ${pod.frostGlow * 0.7})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, pod.r + 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Metallic octagonal base casing
      ctx.save();
      ctx.translate(pod.x, pod.y);
      ctx.fillStyle = '#0e1f30';
      ctx.strokeStyle = pod.lost ? '#4e5d6b' : '#7ad8f5';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const rad = pod.r + 3;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner cryo glass dome
      const innerGrad = ctx.createRadialGradient(-8, -8, 2, 0, 0, pod.r - 6);
      if (pod.lost) {
        innerGrad.addColorStop(0, '#44353c');
        innerGrad.addColorStop(1, '#1a1e24');
      } else {
        innerGrad.addColorStop(0, '#eaffff');
        innerGrad.addColorStop(0.45, coreColor);
        innerGrad.addColorStop(1, '#082032');
      }
      ctx.fillStyle = innerGrad;
      ctx.beginPath();
      ctx.arc(0, 0, pod.r - 8, 0, Math.PI * 2);
      ctx.fill();

      // Frost crystal crosshairs inside dome
      if (!pod.lost) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, -14);
        ctx.lineTo(0, 14);
        ctx.moveTo(-14, 0);
        ctx.lineTo(14, 0);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255, 66, 97, 0.7)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-10, -10);
        ctx.lineTo(10, 10);
        ctx.moveTo(10, -10);
        ctx.lineTo(-10, 10);
        ctx.stroke();
      }

      // Diegetic thermal integrity ring
      const integrity = 1 - heat;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, pod.r + 7, 0, Math.PI * 2);
      ctx.stroke();

      if (!pod.lost) {
        ctx.strokeStyle = coreColor;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, pod.r + 7, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * integrity);
        ctx.stroke();
      }

      // Pod ID & Temp readout
      const tempC = Math.round(lerp(CONFIG.baseTempC, CONFIG.thawTempC, heat));
      ctx.fillStyle = pod.lost ? '#ff647d' : '#c9f3ff';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(pod.lost ? 'THAWED' : `${pod.label} ${tempC}°C`, 0, pod.r + 12);

      ctx.restore();
    }
  }

  function drawCryoCells() {
    for (const c of cryoCells) {
      const bob = Math.sin(c.phase) * 4;
      const glow = ctx.createRadialGradient(c.x, c.y + bob, 2, c.x, c.y + bob, 26);
      glow.addColorStop(0, 'rgba(130, 250, 255, 0.55)');
      glow.addColorStop(1, 'rgba(84, 232, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c.x, c.y + bob, 26, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(c.x, c.y + bob);
      ctx.rotate(Math.PI * 0.25);
      ctx.fillStyle = '#c8fcff';
      ctx.strokeStyle = '#1fbce6';
      ctx.lineWidth = 2;
      ctx.fillRect(-9, -9, 18, 18);
      ctx.strokeRect(-9, -9, 18, 18);
      ctx.restore();
    }
  }

  function drawMetallicStructures() {
    ctx.save();
    // Solid metallic vault floor slab
    const floorGrad = ctx.createLinearGradient(ARENA.x, FLOOR_Y, ARENA.x, ARENA.bottom);
    floorGrad.addColorStop(0, '#365c78');
    floorGrad.addColorStop(0.25, '#1d3952');
    floorGrad.addColorStop(1, '#0e1e2e');
    ctx.fillStyle = floorGrad;
    ctx.fillRect(ARENA.x, FLOOR_Y, ARENA.w, ARENA.bottom - FLOOR_Y);

    // Top frost glaze on floor deck
    ctx.fillStyle = 'rgba(182, 240, 255, 0.32)';
    ctx.fillRect(ARENA.x, FLOOR_Y, ARENA.w, 4);

    // Vertical industrial I-beam support columns & X-bracing
    for (const col of SUPPORT_COLUMNS) {
      const g = ctx.createLinearGradient(col.x, 0, col.x + col.w, 0);
      g.addColorStop(0, '#13273b');
      g.addColorStop(0.5, '#3b6280');
      g.addColorStop(1, '#102233');
      ctx.fillStyle = g;
      ctx.fillRect(col.x, col.y1, col.w, col.y2 - col.y1);
      ctx.strokeStyle = 'rgba(120, 212, 245, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(col.x, col.y1, col.w, col.y2 - col.y1);

      // Bolt rungs along columns
      ctx.fillStyle = 'rgba(190, 238, 255, 0.28)';
      for (let ry = col.y1 + 14; ry < col.y2 - 10; ry += 26) {
        ctx.fillRect(col.x + 3, ry, col.w - 6, 3);
      }
    }

    // Subtle steel diagonal cross-braces under center platform
    ctx.strokeStyle = 'rgba(58, 102, 134, 0.42)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(526, 414);
    ctx.lineTo(754, FLOOR_Y);
    ctx.moveTo(754, 414);
    ctx.lineTo(526, FLOOR_Y);
    ctx.stroke();

    ctx.restore();
  }

  function drawAngledBumpers() {
    for (const b of angledBumpers) {
      ctx.save();
      const flash = b.hitFlash;

      // Soft reflective glow
      ctx.strokeStyle = flash > 0.1
        ? `rgba(255, 255, 255, ${0.45 + flash * 0.45})`
        : 'rgba(84, 232, 255, 0.25)';
      ctx.lineWidth = flash > 0.1 ? 18 : 13;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();

      // Reinforced angled metallic bumper plate
      ctx.strokeStyle = flash > 0.1 ? '#ffffff' : '#2c5573';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();

      // Glossy cyan ice-mirror rim
      ctx.strokeStyle = flash > 0.1 ? '#b8fcff' : '#6cf0ff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();

      // Endcap steel bolts
      for (const [bx, by] of [[b.x1, b.y1], [b.x2, b.y2]]) {
        ctx.fillStyle = '#0e2234';
        ctx.strokeStyle = '#9ef4ff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(bx, by, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawLaunchedFilaments() {
    for (const lf of launchedFilaments) {
      if (lf.trail.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = lf.color;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      ctx.moveTo(lf.trail[0].x, lf.trail[0].y);
      for (let i = 1; i < lf.trail.length; i++) {
        ctx.lineTo(lf.trail[i].x, lf.trail[i].y);
      }
      ctx.lineTo(lf.x, lf.y);
      ctx.stroke();

      // Bright inner core bead
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(lf.x, lf.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = lf.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawPyrometerArray() {
    if (!pyrometerArray.length) return;
    ctx.save();

    // Left-side metallic pyrometer emitter manifold rack
    const topY = pyrometerArray[0].ey - 22;
    const botY = pyrometerArray[pyrometerArray.length - 1].ey + 22;
    const rackX = ARENA.x + 2;
    const rackW = 26;
    const rackH = botY - topY;
    const rg = ctx.createLinearGradient(rackX, topY, rackX + rackW, topY);
    rg.addColorStop(0, '#13273b');
    rg.addColorStop(0.55, '#2b4d68');
    rg.addColorStop(1, '#102233');
    ctx.fillStyle = rg;
    ctx.strokeStyle = 'rgba(130, 224, 255, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(rackX, topY, rackW, rackH, 6);
    ctx.fill();
    ctx.stroke();

    // Tiny manifold label
    ctx.save();
    ctx.fillStyle = 'rgba(180, 240, 255, 0.65)';
    ctx.font = '700 8px "Cascadia Code", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('PYRO', rackX + rackW * 0.5, topY + 10);
    if (cycle === 1 && !pyrometerSynced && state === 'playing') {
      ctx.fillStyle = 'rgba(148, 242, 255, 0.85)';
      ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillText('KEYS 1-4 · AIM · CLICK', rackX, topY - 12);
    }
    ctx.restore();

    // Draw each channel's emitter, receiver, and active/matched filament
    pyrometerArray.forEach((ch, idx) => {
      const wave = Math.sin(elapsed * 2.2 + ch.phase);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.4 + ch.phase);
      const isSelected = selectedFilamentIndex === idx;
      const playerNearR = dist(drone.x, drone.y, ch.rx, ch.ry) < 56;
      const glowBoost = ch.matched || isSelected || playerNearR ? 1 : 0;

      if (ch.mismatchFlash > 0) {
        ch.mismatchFlash = Math.max(0, ch.mismatchFlash - 0.04);
      }

      // Draw connected filament only when matched!
      if (ch.matched) {
        const cp1x = lerp(ch.ex, ch.rx, 0.32);
        const cp1y = ch.ey + wave * 12;
        const cp2x = lerp(ch.ex, ch.rx, 0.68);
        const cp2y = ch.ry - wave * 12;

        // Outer filament aura glow
        ctx.strokeStyle = ch.glow;
        ctx.globalAlpha = 0.32 + pulse * 0.16;
        ctx.lineWidth = 7.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ch.ex, ch.ey);
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, ch.rx, ch.ry);
        ctx.stroke();

        // Core colored filament thread
        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = ch.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(ch.ex, ch.ey);
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, ch.rx, ch.ry);
        ctx.stroke();

        // Inner shimmering white core
        ctx.globalAlpha = 0.72 + pulse * 0.25;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.0;
        ctx.setLineDash([12, 22]);
        ctx.lineDashOffset = -elapsed * (48 + ch.phase * 6);
        ctx.beginPath();
        ctx.moveTo(ch.ex, ch.ey);
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, ch.rx, ch.ry);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Emitter diode lens on left rack (clickable / keys 1-4)
      ctx.globalAlpha = 1;
      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ch.ex, ch.ey, 12 + pulse * 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = '#071522';
      ctx.beginPath();
      ctx.arc(ch.ex, ch.ey, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = ch.color;
      ctx.lineWidth = isSelected ? 2.8 : 2;
      ctx.stroke();
      ctx.fillStyle = ch.color;
      ctx.beginPath();
      ctx.arc(ch.ex, ch.ey, 4 + pulse * 0.8, 0, Math.PI * 2);
      ctx.fill();

      // Keybind hint beside unmatched emitter
      if (!ch.matched) {
        ctx.fillStyle = isSelected ? '#ffffff' : 'rgba(200, 238, 255, 0.7)';
        ctx.font = '700 8.5px "Cascadia Code", Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), ch.ex + 13, ch.ey);
      }

      // Matching colored optical receiver dish on right side
      const rx = ch.rx;
      const ry = ch.ry;
      const rGlow = ctx.createRadialGradient(rx, ry, 2, rx, ry, 22 + glowBoost * 8);
      rGlow.addColorStop(0, ch.mismatchFlash > 0 ? 'rgba(255, 66, 97, 0.75)' : ch.glow);
      rGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rGlow;
      ctx.beginPath();
      ctx.arc(rx, ry, 22 + glowBoost * 8, 0, Math.PI * 2);
      ctx.fill();

      // Receiver metallic housing
      ctx.fillStyle = '#122638';
      ctx.strokeStyle = ch.mismatchFlash > 0 ? '#ff4261' : ch.color;
      ctx.lineWidth = ch.matched ? 2.8 : 2.2;
      ctx.beginPath();
      ctx.arc(rx, ry, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Inner receiver core lens
      ctx.fillStyle = ch.mismatchFlash > 0 ? '#ff4261' : ch.color;
      ctx.beginPath();
      ctx.arc(rx, ry, (ch.matched ? 6.2 : 4.6) + pulse * 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(rx - 1.5, ry - 1.5, 1.8, 0, Math.PI * 2);
      ctx.fill();

      // Status / Frost-value readout badge beside receiver
      const displayVal = ch.matched ? 'LOCK' : `${Math.round(ch.frostValue + wave * 3)}°`;
      ctx.fillStyle = 'rgba(6, 16, 26, 0.85)';
      ctx.beginPath();
      ctx.roundRect(rx - 56, ry - 9, 40, 18, 4);
      ctx.fill();
      ctx.strokeStyle = ch.mismatchFlash > 0 ? '#ff4261' : ch.color;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = ch.matched ? '#ffffff' : ch.color;
      ctx.font = '700 9.5px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(displayVal, rx - 36, ry);
    });

    // Live controlled-angle launch preview with exact 1-bounce bumper reflection raycast
    if (state === 'playing' && selectedFilamentIndex >= 0) {
      const sel = pyrometerArray[selectedFilamentIndex];
      if (sel && !sel.matched) {
        if (input.useMouseAim && elapsed - input.lastMouseMove < 8) {
          selectedLaunchAngle = clamp(
            Math.atan2(input.mouseY - sel.ey, input.mouseX - sel.ex),
            -1.32,
            1.32
          );
        }

        // Multi-bounce accurate raycast preview (exact vector reflection off angled bumpers)
        let curX = sel.ex;
        let curY = sel.ey;
        let curDx = Math.cos(selectedLaunchAngle);
        let curDy = Math.sin(selectedLaunchAngle);
        const maxBounces = 3;

        for (let seg = 0; seg < maxBounces; seg++) {
          let bestT = 900;
          let hitKind = null;
          let hitX = curX + curDx * bestT;
          let hitY = curY + curDy * bestT;
          let hitNx = 0;
          let hitNy = 0;

          // 1. Intersect angled bumper walls
          for (const b of angledBumpers) {
            const sx = b.x2 - b.x1;
            const sy = b.y2 - b.y1;
            const denom = curDx * sy - curDy * sx;
            if (Math.abs(denom) < 0.0001) continue;
            const t = ((b.x1 - curX) * sy - (b.y1 - curY) * sx) / denom;
            const u = ((b.x1 - curX) * curDy - (b.y1 - curY) * curDx) / denom;
            if (t > 10 && t < bestT && u >= 0 && u <= 1) {
              bestT = t;
              hitKind = 'bumper';
              hitX = curX + curDx * t;
              hitY = curY + curDy * t;
              const bLen = Math.hypot(sx, sy) || 1;
              let nx = -sy / bLen;
              let ny = sx / bLen;
              if (curDx * nx + curDy * ny > 0) { nx = -nx; ny = -ny; }
              hitNx = nx;
              hitNy = ny;
            }
          }

          // 2. Intersect arena boundary walls
          if (curDx > 0.001) {
            const t = (ARENA.right - 8 - curX) / curDx;
            if (t > 8 && t < bestT) { bestT = t; hitKind = 'wall'; hitX = curX + curDx * t; hitY = curY + curDy * t; hitNx = -1; hitNy = 0; }
          } else if (curDx < -0.001) {
            const t = (ARENA.x + 8 - curX) / curDx;
            if (t > 8 && t < bestT) { bestT = t; hitKind = 'wall'; hitX = curX + curDx * t; hitY = curY + curDy * t; hitNx = 1; hitNy = 0; }
          }
          if (curDy > 0.001) {
            const t = (FLOOR_Y - 8 - curY) / curDy;
            if (t > 8 && t < bestT) { bestT = t; hitKind = 'wall'; hitX = curX + curDx * t; hitY = curY + curDy * t; hitNx = 0; hitNy = -1; }
          } else if (curDy < -0.001) {
            const t = (ARENA.y + 8 - curY) / curDy;
            if (t > 8 && t < bestT) { bestT = t; hitKind = 'wall'; hitX = curX + curDx * t; hitY = curY + curDy * t; hitNx = 0; hitNy = 1; }
          }

          // 3. Stop preview if ray hits a receiver dish (highlight matching target!)
          let hitReceiver = null;
          for (const rec of pyrometerArray) {
            const fx = rec.rx - curX;
            const fy = rec.ry - curY;
            const proj = fx * curDx + fy * curDy;
            if (proj > 10 && proj < bestT) {
              const perpSq = fx * fx + fy * fy - proj * proj;
              if (perpSq <= 18 * 18) {
                bestT = proj;
                hitKind = 'receiver';
                hitReceiver = rec;
                hitX = curX + curDx * proj;
                hitY = curY + curDy * proj;
              }
            }
          }

          // Draw segment
          ctx.globalAlpha = seg === 0 ? 0.88 : Math.max(0.32, 0.72 - seg * 0.18);
          ctx.strokeStyle = seg === 0 ? sel.color : '#ffffff';
          ctx.lineWidth = seg === 0 ? 2.4 : 1.8;
          ctx.setLineDash([8, 6]);
          ctx.lineDashOffset = -elapsed * 65;
          ctx.beginPath();
          ctx.moveTo(curX, curY);
          ctx.lineTo(hitX, hitY);
          ctx.stroke();

          if (hitKind === 'receiver' && hitReceiver) {
            const isMatch = hitReceiver.color === sel.color && !hitReceiver.matched;
            ctx.setLineDash([]);
            ctx.globalAlpha = 0.95;
            ctx.strokeStyle = isMatch ? sel.color : '#ff4261';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(hitReceiver.rx, hitReceiver.ry, 18, 0, Math.PI * 2);
            ctx.stroke();
            break;
          }

          if (hitKind === 'bumper' || hitKind === 'wall') {
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(hitX, hitY, hitKind === 'bumper' ? 5 : 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = sel.color;
            ctx.lineWidth = 1.8;
            ctx.stroke();

            const dot = curDx * hitNx + curDy * hitNy;
            curDx = curDx - 2 * dot * hitNx;
            curDy = curDy - 2 * dot * hitNy;
            curX = hitX + hitNx * 4;
            curY = hitY + hitNy * 4;
          } else {
            break;
          }
        }
        ctx.setLineDash([]);

        // Angle readout badge near selected emitter
        const deg = Math.round((selectedLaunchAngle * 180) / Math.PI);
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = 'rgba(6, 16, 26, 0.88)';
        ctx.beginPath();
        ctx.roundRect(sel.ex + 22, sel.ey - 10, 44, 19, 4);
        ctx.fill();
        ctx.strokeStyle = sel.color;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 9.5px "Cascadia Code", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${deg >= 0 ? '+' : ''}${deg}°`, sel.ex + 44, sel.ey);
      }
    }

    ctx.restore();
  }

  function drawFrozenPlatforms() {
    for (const p of PLATFORMS) {
      ctx.save();
      // Drop shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
      ctx.fillRect(p.x + 4, p.y + 6, p.w, p.h);

      if (p.kind === 'frozen') {
        // Steel underside girder
        ctx.fillStyle = '#1b3852';
        ctx.beginPath();
        ctx.roundRect(p.x, p.y + 6, p.w, p.h - 4, 4);
        ctx.fill();
        ctx.strokeStyle = 'rgba(120, 215, 245, 0.42)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Thick glossy frozen ice shelf cap
        const iceGrad = ctx.createLinearGradient(p.x, p.y, p.x, p.y + 11);
        iceGrad.addColorStop(0, '#dcfaff');
        iceGrad.addColorStop(0.55, '#68d9f5');
        iceGrad.addColorStop(1, '#268ab0');
        ctx.fillStyle = iceGrad;
        ctx.beginPath();
        ctx.roundRect(p.x - 2, p.y, p.w + 4, 10, [5, 5, 3, 3]);
        ctx.fill();

        // Small hanging icicles underneath platform
        ctx.fillStyle = 'rgba(170, 242, 255, 0.65)';
        for (let ix = p.x + 18; ix < p.x + p.w - 18; ix += 34) {
          const ih = 7 + ((ix * 13) % 9);
          ctx.beginPath();
          ctx.moveTo(ix - 4, p.y + p.h);
          ctx.lineTo(ix + 4, p.y + p.h);
          ctx.lineTo(ix, p.y + p.h + ih);
          ctx.closePath();
          ctx.fill();
        }
      } else {
        // Industrial metallic catwalk
        const mg = ctx.createLinearGradient(p.x, p.y, p.x, p.y + p.h);
        mg.addColorStop(0, '#5a829e');
        mg.addColorStop(0.45, '#2b4d66');
        mg.addColorStop(1, '#162b3d');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.roundRect(p.x, p.y, p.w, p.h, 3);
        ctx.fill();
        ctx.strokeStyle = 'rgba(165, 228, 250, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Safety grate dashes
        ctx.fillStyle = 'rgba(255, 178, 66, 0.35)';
        for (let hx = p.x + 10; hx < p.x + p.w - 14; hx += 22) {
          ctx.fillRect(hx, p.y + 3, 10, 3);
        }
      }
      ctx.restore();
    }
  }

  function drawKilnZones() {
    for (const k of kilnZones) {
      const kcx = k.x + k.w * 0.5;
      const ratio = clamp((k.temp - k.minTemp) / (k.maxTemp - k.minTemp), 0, 1);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (k.state === 'OVERHEAT' ? 10 : 4));

      let stateColor = '#6f8ea6';
      let glowColor = 'rgba(111, 142, 166, 0.12)';
      if (k.state === 'REGULATED') {
        stateColor = '#69ff9c';
        glowColor = 'rgba(105, 255, 156, 0.28)';
      } else if (k.state === 'COOLING') {
        stateColor = '#54e8ff';
        glowColor = 'rgba(84, 232, 255, 0.35)';
      } else if (k.state === 'OVERHEAT') {
        stateColor = '#ff4261';
        glowColor = `rgba(255, 66, 97, ${0.32 + pulse * 0.25})`;
      } else if (k.state === 'ACTIVE') {
        stateColor = '#ff9c3a';
        glowColor = `rgba(255, 156, 58, ${0.24 + pulse * 0.14})`;
      }

      ctx.save();
      // Ambient kiln heat/cool glow above grate
      const hg = ctx.createRadialGradient(kcx, k.y, 8, kcx, k.y, k.w * 0.65);
      hg.addColorStop(0, glowColor);
      hg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(kcx, k.y, k.w * 0.65, Math.PI, Math.PI * 2);
      ctx.fill();

      // Metallic kiln vent grate housing
      ctx.fillStyle = '#0e1b28';
      ctx.strokeStyle = stateColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(k.x, k.y, k.w, k.h, 4);
      ctx.fill();
      ctx.stroke();

      // Inner glowing coil slots
      ctx.fillStyle = stateColor;
      ctx.globalAlpha = k.state === 'IDLE' ? 0.28 : 0.72 + pulse * 0.25;
      for (let sx = k.x + 10; sx < k.x + k.w - 14; sx += 16) {
        ctx.fillRect(sx, k.y + 3, 9, k.h - 6);
      }
      ctx.globalAlpha = 1;

      // Individual temperature indicator bar above kiln
      const barW = 84;
      const barX = kcx - barW * 0.5;
      const barY = k.y - 16;
      ctx.fillStyle = 'rgba(6, 16, 26, 0.85)';
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, 8, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(130, 215, 255, 0.32)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = stateColor;
      ctx.beginPath();
      ctx.roundRect(barX + 1, barY + 1, Math.max(4, (barW - 2) * ratio), 6, 3);
      ctx.fill();

      // Label: ID, linked circuit dot, live °C readout & activation state
      ctx.fillStyle = k.color || stateColor;
      ctx.beginPath();
      ctx.arc(barX - 8, barY + 4, 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = stateColor;
      ctx.fillText(`${k.id} [${k.channelId}] · ${Math.round(k.temp)}°C · ${k.state}`, kcx, barY - 3);

      ctx.restore();
    }
  }

  function drawStorageCores() {
    for (const sc of storageCores) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (sc.temp > sc.limitTemp ? 12 : 3.2));
      const overLimit = sc.temp > sc.limitTemp;
      const ratio = clamp((sc.temp - sc.safeTemp) / (sc.limitTemp - sc.safeTemp), 0, 1.35);

      ctx.save();
      if (sc.shattered) {
        ctx.fillStyle = '#2a1d24';
        ctx.strokeStyle = '#ff4261';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, sc.r * 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.font = '700 8px "Cascadia Code", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ff4261';
        ctx.fillText('LOST', sc.x, sc.y - sc.r - 4);
        ctx.restore();
        continue;
      }

      const coreColor = overLimit ? '#ff4261' : (ratio > 0.7 ? '#ffaa3b' : '#54e8ff');
      const glow = ctx.createRadialGradient(sc.x, sc.y, 2, sc.x, sc.y, sc.r + 16);
      glow.addColorStop(0, overLimit ? `rgba(255, 66, 97, ${0.42 + pulse * 0.28})` : 'rgba(84, 232, 255, 0.28)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, sc.r + 16, 0, Math.PI * 2);
      ctx.fill();

      // Fragile cylindrical glass containment housing
      ctx.fillStyle = '#0a1c2d';
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = overLimit ? 2.6 : 2;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, sc.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Inner crystal core
      ctx.fillStyle = coreColor;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, sc.r * 0.5 + pulse * 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(sc.x - 2.5, sc.y - 2.5, 2.6, 0, Math.PI * 2);
      ctx.fill();

      // Fracture cracks when damaged
      if (sc.damaged) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sc.x - 7, sc.y - 9);
        ctx.lineTo(sc.x - 1, sc.y - 1);
        ctx.lineTo(sc.x + 8, sc.y + 5);
        ctx.stroke();
      }

      // Tiny integrity ring around core
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, sc.r + 4, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * (sc.integrity / 100));
      ctx.stroke();

      // Temperature & limit readout label
      ctx.font = '700 8.5px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = coreColor;
      ctx.fillText(`${sc.id} ${Math.round(sc.temp)}°/${sc.limitTemp}°`, sc.x, sc.y - sc.r - 6);
      ctx.restore();
    }
  }

  function drawFrostFractures() {
    for (const f of frostFractures) {
      ctx.save();
      if (f.state === 'broken') {
        // Subtle dashed ghost outline showing where the frost bridge will re-freeze
        const progress = clamp(1 - f.timer / 4.2, 0, 1);
        ctx.strokeStyle = `rgba(110, 224, 255, ${0.14 + progress * 0.25})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 6]);
        ctx.strokeRect(f.x + 2, f.y + 2, f.w - 4, f.h - 4);
        ctx.setLineDash([]);
        ctx.restore();
        continue;
      }

      const tx = f.x + f.shake;
      const ty = f.y + (f.state === 'cracking' ? Math.cos(elapsed * 52) * 1.2 : 0);
      const scaleAlpha = f.regrow;

      ctx.globalAlpha = scaleAlpha;
      // Translucent brittle ice slab
      const fg = ctx.createLinearGradient(tx, ty, tx, ty + f.h);
      if (f.state === 'cracking') {
        fg.addColorStop(0, '#ffffff');
        fg.addColorStop(0.5, '#92eeff');
        fg.addColorStop(1, '#3694b8');
      } else {
        fg.addColorStop(0, 'rgba(220, 250, 255, 0.92)');
        fg.addColorStop(0.55, 'rgba(112, 222, 250, 0.78)');
        fg.addColorStop(1, 'rgba(42, 132, 168, 0.75)');
      }
      ctx.fillStyle = fg;
      ctx.strokeStyle = f.state === 'cracking' ? '#ffffff' : 'rgba(180, 244, 255, 0.8)';
      ctx.lineWidth = f.state === 'cracking' ? 2 : 1.4;
      ctx.beginPath();
      ctx.roundRect(tx, ty, f.w, f.h, 3);
      ctx.fill();
      ctx.stroke();

      // Jagged fracture crack lines across the ice
      ctx.strokeStyle = f.state === 'cracking' ? '#0b3047' : 'rgba(12, 58, 86, 0.55)';
      ctx.lineWidth = f.state === 'cracking' ? 2 : 1.2;
      ctx.beginPath();
      ctx.moveTo(tx + f.w * 0.22, ty);
      ctx.lineTo(tx + f.w * 0.34, ty + f.h * 0.55);
      ctx.lineTo(tx + f.w * 0.28, ty + f.h);
      ctx.moveTo(tx + f.w * 0.58, ty);
      ctx.lineTo(tx + f.w * 0.48, ty + f.h * 0.48);
      ctx.lineTo(tx + f.w * 0.64, ty + f.h);
      if (f.state === 'cracking') {
        ctx.moveTo(tx + f.w * 0.34, ty + f.h * 0.55);
        ctx.lineTo(tx + f.w * 0.48, ty + f.h * 0.48);
        ctx.moveTo(tx + f.w * 0.76, ty);
        ctx.lineTo(tx + f.w * 0.84, ty + f.h * 0.75);
      }
      ctx.stroke();

      // Tiny sharp frost teeth hanging underneath
      ctx.fillStyle = 'rgba(200, 245, 255, 0.72)';
      for (let ix = tx + 14; ix < tx + f.w - 10; ix += 24) {
        ctx.beginPath();
        ctx.moveTo(ix - 3, ty + f.h);
        ctx.lineTo(ix + 3, ty + f.h);
        ctx.lineTo(ix, ty + f.h + 5);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawStorageContainers() {
    for (const c of CONTAINERS) {
      ctx.save();
      // Shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.fillRect(c.x + 4, c.y + 5, c.w, c.h);

      // Corrugated steel crate body
      const cg = ctx.createLinearGradient(c.x, c.y, c.x, c.y + c.h);
      cg.addColorStop(0, '#2e516d');
      cg.addColorStop(0.5, '#1b354b');
      cg.addColorStop(1, '#102130');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.roundRect(c.x, c.y, c.w, c.h, 5);
      ctx.fill();
      ctx.strokeStyle = 'rgba(128, 220, 250, 0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Vertical corrugation ribs
      ctx.fillStyle = 'rgba(8, 20, 34, 0.38)';
      for (let rx = c.x + 12; rx < c.x + c.w - 10; rx += 14) {
        ctx.fillRect(rx, c.y + 10, 4, c.h - 18);
      }

      // Accent top safety band
      ctx.fillStyle = c.accent;
      ctx.fillRect(c.x + 4, c.y + 4, c.w - 8, 4);

      // Frosted snow cap highlight
      ctx.fillStyle = 'rgba(215, 248, 255, 0.38)';
      ctx.beginPath();
      ctx.roundRect(c.x + 2, c.y, c.w - 4, 4, 2);
      ctx.fill();

      // Stencil label badge
      ctx.fillStyle = 'rgba(225, 248, 255, 0.85)';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.label, c.x + c.w * 0.5, c.y + c.h * 0.58);

      ctx.restore();
    }
  }

  function drawDangerousIceCubes() {
    for (const ic of iceCubes) {
      const cx = ic.x + ic.w * 0.5;
      const cy = ic.y + ic.h * 0.5;
      const pulse = 0.5 + 0.5 * Math.sin(ic.phase);

      ctx.save();
      // Danger red-cyan frost glow
      const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, ic.w * 1.15);
      glow.addColorStop(0, `rgba(255, 66, 97, ${0.32 + pulse * 0.25})`);
      glow.addColorStop(0.55, 'rgba(84, 232, 255, 0.22)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, ic.w * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // Translucent crystalline cube body
      const ig = ctx.createLinearGradient(ic.x, ic.y, ic.x + ic.w, ic.y + ic.h);
      ig.addColorStop(0, '#e6fcff');
      ig.addColorStop(0.45, '#5ad6f5');
      ig.addColorStop(1, '#1d6c91');
      ctx.fillStyle = ig;
      ctx.strokeStyle = '#ff6b81';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ic.x, ic.y, ic.w, ic.h, 5);
      ctx.fill();
      ctx.stroke();

      // Sharp crystalline spikes along all four sides
      ctx.fillStyle = '#c8f8ff';
      const midX = cx;
      const midY = cy;
      const sp = 7;
      // Top spike
      ctx.beginPath(); ctx.moveTo(midX - 5, ic.y); ctx.lineTo(midX, ic.y - sp); ctx.lineTo(midX + 5, ic.y); ctx.closePath(); ctx.fill();
      // Left spike
      ctx.beginPath(); ctx.moveTo(ic.x, midY - 5); ctx.lineTo(ic.x - sp, midY); ctx.lineTo(ic.x, midY + 5); ctx.closePath(); ctx.fill();
      // Right spike
      ctx.beginPath(); ctx.moveTo(ic.x + ic.w, midY - 5); ctx.lineTo(ic.x + ic.w + sp, midY); ctx.lineTo(ic.x + ic.w, midY + 5); ctx.closePath(); ctx.fill();

      // Pulsing crimson hazard core
      ctx.fillStyle = `rgba(255, 58, 92, ${0.7 + pulse * 0.3})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 5.5 + pulse * 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx - 1.5, cy - 1.5, 2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawFootprints() {
    for (const fp of footprints) {
      const alpha = (fp.life / fp.maxLife) * 0.24;
      ctx.save();
      ctx.translate(fp.x, fp.y);
      ctx.rotate(fp.angle);
      ctx.fillStyle = `rgba(170, 238, 255, ${alpha})`;
      ctx.beginPath();
      ctx.roundRect(-4.5, -2.5, 9, 5, 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawExplorerHeadlamp() {
    const beamLen = 195;
    const lampX = drone.x + Math.cos(drone.angle) * 10;
    const lampY = drone.y + Math.sin(drone.angle) * 10;
    const grad = ctx.createRadialGradient(lampX, lampY, 6, lampX, lampY, beamLen);
    grad.addColorStop(0, 'rgba(205, 248, 255, 0.22)');
    grad.addColorStop(0.55, 'rgba(110, 224, 255, 0.08)');
    grad.addColorStop(1, 'rgba(110, 224, 255, 0)');

    ctx.save();
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(lampX, lampY);
    ctx.arc(lampX, lampY, beamLen, drone.angle - 0.36, drone.angle + 0.36);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawBeam() {
    if (!drone.firing || state !== 'playing') return;

    const nozzle = getNozzlePos();
    const nozzleX = nozzle.x;
    const nozzleY = nozzle.y;
    const grad = ctx.createRadialGradient(nozzleX, nozzleY, 6, nozzleX, nozzleY, CONFIG.beamRange);
    grad.addColorStop(0, 'rgba(220, 254, 255, 0.55)');
    grad.addColorStop(0.45, 'rgba(84, 232, 255, 0.26)');
    grad.addColorStop(1, 'rgba(84, 232, 255, 0)');

    ctx.save();
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(nozzleX, nozzleY);
    ctx.arc(
      nozzleX,
      nozzleY,
      CONFIG.beamRange,
      drone.angle - CONFIG.beamHalfAngle,
      drone.angle + CONFIG.beamHalfAngle
    );
    ctx.closePath();
    ctx.fill();

    // Inner bright jet core
    ctx.strokeStyle = 'rgba(215, 253, 255, 0.65)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(nozzleX, nozzleY);
    ctx.lineTo(
      nozzleX + Math.cos(drone.angle) * (CONFIG.beamRange * 0.42),
      nozzleY + Math.sin(drone.angle) * (CONFIG.beamRange * 0.42)
    );
    ctx.stroke();
    ctx.restore();
  }

  function drawShockwaves() {
    for (const s of shockwaves) {
      const alpha = s.life / s.maxLife;
      ctx.strokeStyle = `rgba(120, 248, 255, ${alpha * 0.85})`;
      ctx.lineWidth = 10 * alpha + 2;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.5})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * 0.88, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function drawWisps() {
    for (const w of wisps) {
      const pulse = 0.5 + 0.5 * Math.sin(w.phase);
      const r = w.r + pulse * 3;
      const glow = ctx.createRadialGradient(w.x, w.y, 2, w.x, w.y, r * 2.1);
      glow.addColorStop(0, w.hitFlash > 0.1 ? 'rgba(180, 250, 255, 0.8)' : 'rgba(255, 110, 48, 0.7)');
      glow.addColorStop(1, 'rgba(255, 70, 30, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(w.x, w.y, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = w.hitFlash > 0.1 ? '#ffffff' : '#ffcf70';
      ctx.beginPath();
      ctx.arc(w.x, w.y, w.r * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawDrone() {
    // Cryo-Tech Explorer ("Operator-07") in an insulated sub-zero suit
    const speed = Math.hypot(drone.vx, drone.vy);
    const moveFactor = state === 'title' ? 0.65 : clamp(speed / 190, 0, 1);
    const stride = Math.sin(drone.walkPhase) * 6.5 * moveFactor;
    const breathe = Math.sin(drone.thrusterPhase * 0.45) * 0.65;
    const recoil = drone.recoil * 4;
    const coolantRatio = clamp(drone.coolant / drone.maxCoolant, 0, 1);
    const coolantColor = coolantRatio > 0.25 ? '#54e8ff' : '#ff4d6d';

    ctx.save();
    ctx.translate(drone.x, drone.y);

    // Grounded soft shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
    ctx.beginPath();
    ctx.ellipse(0, 9, 17, 13, 0, 0, Math.PI * 2);
    ctx.fill();

    // LN2 docking pad recharge aura
    if (drone.onPad) {
      const pulse = Math.sin(drone.thrusterPhase) * 2.5;
      ctx.strokeStyle = 'rgba(130, 255, 255, 0.72)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 29 + pulse, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(195, 255, 255, 0.28)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, 24 - pulse * 0.4, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.rotate(drone.angle);

    // 1. Insulated Explorer Boots (alternating stride underneath suit)
    const drawBoot = (bx, by) => {
      ctx.fillStyle = '#182b3d';
      ctx.strokeStyle = '#6ecae6';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(bx - 5, by - 4, 11, 8, 3);
      ctx.fill();
      ctx.stroke();
      // Toe tread highlight
      ctx.fillStyle = '#a8eaff';
      ctx.fillRect(bx + 2.5, by - 2.5, 2.5, 5);
    };
    drawBoot(stride, -8.5);
    drawBoot(-stride, 8.5);

    // 2. Flexible Cryo-Hose connecting backpack tank to sprayer lance
    ctx.strokeStyle = '#1a3852';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-12, 7.5);
    ctx.quadraticCurveTo(-5, 19, 10 - recoil * 0.5, 12.5);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(110, 232, 255, 0.5)';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // 3. Dual Pressurized LN2 Backpack Cryo-Tanks
    [-6.5, 6.5].forEach((ty) => {
      // Metallic cylinder casing
      ctx.fillStyle = '#1b354d';
      ctx.strokeStyle = '#7ad4ef';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-18, ty - 4.6, 12, 9.2, 4);
      ctx.fill();
      ctx.stroke();

      // Live glowing fluid level sight-bar
      ctx.fillStyle = '#071522';
      ctx.fillRect(-15.5, ty - 2.2, 7.2, 4.4);
      ctx.fillStyle = coolantColor;
      ctx.fillRect(-15.5, ty - 2.2, 7.2 * Math.max(0.12, coolantRatio), 4.4);
    });

    // Cryo-Pulse ready beacon dot between backpack tanks
    const pulseReady = drone.pulseCooldown <= 0 && drone.coolant >= CONFIG.pulseCost;
    ctx.fillStyle = pulseReady ? '#78f8ff' : '#355068';
    ctx.beginPath();
    ctx.arc(-11.5, 0, pulseReady ? 2.4 : 1.7, 0, Math.PI * 2);
    ctx.fill();

    // 4. Left Forearm (stabilizes balance while walking)
    const leftSwing = -stride * 0.45;
    ctx.fillStyle = '#c5e2f0';
    ctx.strokeStyle = '#1f4463';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-1 + leftSwing, -16, 14, 6.5, 3);
    ctx.fill();
    ctx.stroke();
    // Insulated glove
    ctx.fillStyle = '#204564';
    ctx.beginPath();
    ctx.arc(12.5 + leftSwing, -12.8, 3.6, 0, Math.PI * 2);
    ctx.fill();

    // 5. Right Arm & Handheld LN2 Cryo-Sprayer Lance
    ctx.fillStyle = '#d3edf9';
    ctx.strokeStyle = '#1f4463';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-2 - recoil * 0.5, 9, 14, 6.8, 3);
    ctx.fill();
    ctx.stroke();

    // Lance barrel body
    ctx.fillStyle = '#284c69';
    ctx.strokeStyle = '#8eeeff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(7 - recoil, 6, 19, 6.2, 2.5);
    ctx.fill();
    ctx.stroke();

    // Cooling ribs on lance
    ctx.fillStyle = '#92efff';
    ctx.fillRect(11 - recoil, 5.5, 2, 7.2);
    ctx.fillRect(16 - recoil, 5.5, 2, 7.2);

    // Sprayer nozzle tip glow
    ctx.fillStyle = drone.firing ? '#ffffff' : coolantColor;
    ctx.beginPath();
    ctx.roundRect(24 - recoil, 6.6, 4.5, 5, 1.5);
    ctx.fill();
    if (drone.firing) {
      ctx.fillStyle = 'rgba(130, 248, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(28 - recoil, 9, 7.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Heavy Insulated Torso & Shoulder Pauldrons
    const torsoGrad = ctx.createLinearGradient(-8, -13, 10, 13);
    torsoGrad.addColorStop(0, '#a6cde0');
    torsoGrad.addColorStop(0.5, '#e8f7ff');
    torsoGrad.addColorStop(1, '#79a8c2');
    ctx.fillStyle = torsoGrad;
    ctx.strokeStyle = '#1a3a54';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.roundRect(-9, -13 - breathe * 0.3, 18, 26 + breathe * 0.6, 8);
    ctx.fill();
    ctx.stroke();

    // High-vis cyan safety shoulder stripes
    ctx.fillStyle = '#38d6f5';
    ctx.fillRect(-3.5, -12, 5.5, 4.2);
    ctx.fillRect(-3.5, 7.8, 5.5, 4.2);

    // Reinforced arctic collar ring
    ctx.strokeStyle = '#294c6b';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(1, 0, 10.6, 0, Math.PI * 2);
    ctx.stroke();

    // 7. Cryo-Explorer Helmet & Polarized HUD Visor
    const helmGrad = ctx.createRadialGradient(2.5, -3.5, 1.5, 1, 0, 10.5);
    helmGrad.addColorStop(0, '#ffffff');
    helmGrad.addColorStop(0.65, '#d5eef9');
    helmGrad.addColorStop(1, '#6d99b5');
    ctx.fillStyle = helmGrad;
    ctx.strokeStyle = '#1a3954';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(1, 0, 9.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Dark tinted visor facing forward
    ctx.fillStyle = '#092033';
    ctx.beginPath();
    ctx.ellipse(5.8, 0, 4.8, 7.2, 0, -Math.PI * 0.55, Math.PI * 0.55);
    ctx.closePath();
    ctx.fill();

    // Glowing cyan visor reflection arc
    ctx.strokeStyle = '#6cf3ff';
    ctx.lineWidth = 1.9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(4.2, 0, 5.2, -0.78, 0.72);
    ctx.stroke();

    // Mini helmet headlamp housing
    ctx.fillStyle = '#e6fbff';
    ctx.beginPath();
    ctx.arc(9.8, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();

    // Side comms ear-pods
    ctx.fillStyle = '#2c5473';
    ctx.fillRect(-1.5, -10.8, 4.5, 2.6);
    ctx.fillRect(-1.5, 8.2, 4.5, 2.6);

    ctx.restore();
  }

  function drawParticles() {
    for (const p of particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + alpha * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawFrostMotes() {
    for (const m of frostMotes) {
      const twinkle = 0.65 + 0.35 * Math.sin(m.twinkle);
      ctx.fillStyle = `rgba(210, 248, 255, ${m.alpha * twinkle})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();

      // Subtle crystalline star glint on larger floating ice particles
      if (m.r > 2.3 && twinkle > 0.85) {
        ctx.strokeStyle = `rgba(235, 252, 255, ${m.alpha * 0.8})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(m.x - m.r * 1.8, m.y);
        ctx.lineTo(m.x + m.r * 1.8, m.y);
        ctx.moveTo(m.x, m.y - m.r * 1.8);
        ctx.lineTo(m.x, m.y + m.r * 1.8);
        ctx.stroke();
      }
    }
  }

  function drawFloatingTexts() {
    ctx.font = '700 14px "Cascadia Code", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of floatingTexts) {
      const alpha = clamp(t.life / t.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#031018';
      ctx.fillText(t.text, t.x + 1, t.y + 1);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------------
  // Resize & Coordinate Mapping
  // ---------------------------------------------------------------------------
  function handleResize() {
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(view.width * view.dpr);
    canvas.height = Math.floor(view.height * view.dpr);

    const scaleX = view.width / WORLD_W;
    const scaleY = view.height / WORLD_H;
    view.scale = Math.min(scaleX, scaleY);
    view.offsetX = (view.width - WORLD_W * view.scale) * 0.5;
    view.offsetY = (view.height - WORLD_H * view.scale) * 0.5;
  }

  function clientToWorld(clientX, clientY) {
    return {
      x: (clientX - view.offsetX) / view.scale,
      y: (clientY - view.offsetY) / view.scale,
    };
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------
  window.addEventListener('resize', handleResize);

  window.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }

    input.keys.add(e.code);

    if (e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'Space') {
      drone.jumpBufferTimer = CONFIG.jumpBufferTime;
    }

    // Quick-select filament colors 1-6 during gameplay
    if (state === 'playing' && ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'].includes(e.code)) {
      const idx = Number(e.code.replace('Digit', '')) - 1;
      if (pyrometerArray[idx] && !pyrometerArray[idx].matched) {
        selectedFilamentIndex = selectedFilamentIndex === idx ? -1 : idx;
        audio.playTone({ freq: 520 + idx * 90, duration: 0.08, type: 'triangle', volume: 0.05 });
      }
    }

    if (e.code === 'Escape' && state === 'title' && menuView !== 'main') {
      openMenuView('main');
    } else if (e.code === 'KeyP' || e.code === 'Escape') {
      if (state === 'playing' || state === 'paused') togglePause();
    } else if (e.code === 'KeyM') {
      toggleMute();
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE') {
      activateCryoPulse();
    } else if (e.code === 'Enter' && ((state === 'title' && menuView === 'main') || state === 'gameover')) {
      startGame();
    }
  });

  window.addEventListener('keyup', (e) => {
    input.keys.delete(e.code);
  });

  canvas.addEventListener('mousemove', (e) => {
    const pos = clientToWorld(e.clientX, e.clientY);
    input.mouseX = pos.x;
    input.mouseY = pos.y;
    input.useMouseAim = true;
    input.lastMouseMove = elapsed;
  });

  canvas.addEventListener('mousedown', (e) => {
    audio.unlock();
    const pos = clientToWorld(e.clientX, e.clientY);
    input.mouseX = pos.x;
    input.mouseY = pos.y;
    input.useMouseAim = true;
    input.lastMouseMove = elapsed;

    if (e.button === 0) {
      // Check pyrometer emitter selection & receiver color matching during play
      if (state === 'playing') {
        let handled = false;
        // 1. Click an emitter diode on the left rack to select its filament color
        for (let i = 0; i < pyrometerArray.length; i++) {
          const ch = pyrometerArray[i];
          if (!ch.matched && dist(pos.x, pos.y, ch.ex, ch.ey) <= 18) {
            selectedFilamentIndex = selectedFilamentIndex === i ? -1 : i;
            audio.playTone({ freq: 520 + i * 90, duration: 0.08, type: 'triangle', volume: 0.05 });
            handled = true;
            break;
          }
        }
        // 2. Click a receiver dish on the right wall to match colors
        if (!handled && selectedFilamentIndex >= 0) {
          for (let i = 0; i < pyrometerArray.length; i++) {
            const target = pyrometerArray[i];
            if (dist(pos.x, pos.y, target.rx, target.ry) <= 22) {
              handled = true;
              const selected = pyrometerArray[selectedFilamentIndex];
              if (!target.matched && selected && selected.color === target.color) {
                target.matched = true;
                target.frostValue = target.targetValue;
                selectedFilamentIndex = -1;
                score += 250;
                audio.playSeal();
                spawnBurst(target.rx, target.ry, 22, target.color, 160, 0.5, 3.6);
                addFloatingText(target.rx - 20, target.ry - 20, 'MATCHED +250', target.color);

                if (!pyrometerSynced && pyrometerArray.every((p) => p.matched)) {
                  pyrometerSynced = true;
                  score += 500;
                  audio.playCycleUp();
                  showCycleBanner('PYROMETER SYNC +500');
                }
              } else {
                target.mismatchFlash = 1;
                triggerShake(5, 0.14);
                audio.playTone({ freq: 180, endFreq: 110, duration: 0.16, type: 'sawtooth', volume: 0.07 });
                addFloatingText(target.rx - 20, target.ry - 20, 'MISMATCH!', '#ff4261');
              }
              break;
            }
          }
        }
        if (handled) return;
        // 3. Otherwise, launch the selected filament bolt using the controlled launch angle!
        if (selectedFilamentIndex >= 0) {
          const sel = pyrometerArray[selectedFilamentIndex];
          if (sel && !sel.matched) {
            const ang = clamp(
              Math.atan2(pos.y - sel.ey, pos.x - sel.ex),
              -1.32,
              1.32
            );
            selectedLaunchAngle = ang;
            const speed = 560;
            launchedFilaments.push({
              x: sel.ex + Math.cos(ang) * 10,
              y: sel.ey + Math.sin(ang) * 10,
              vx: Math.cos(ang) * speed,
              vy: Math.sin(ang) * speed,
              color: sel.color,
              bounces: 0,
              bounceCooldown: 0,
              life: 3.5,
              trail: [{ x: sel.ex, y: sel.ey }],
            });
            selectedFilamentIndex = -1;
            audio.playFilamentLaunch();
            return;
          }
        }
      }
      input.mouseDown = true;
    } else if (e.button === 2) {
      activateCryoPulse();
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) input.mouseDown = false;
  });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('blur', () => {
    input.keys.clear();
    input.mouseDown = false;
    if (state === 'playing') togglePause();
  });

  // UI Buttons — Main Menu & Sub-menus
  ui.btnStart.addEventListener('click', startGame);
  ui.btnHowToPlay.addEventListener('click', () => openMenuView('howto'));
  ui.btnSettings.addEventListener('click', () => {
    syncSettingsUI();
    openMenuView('settings');
  });
  ui.btnHowToBack.addEventListener('click', () => openMenuView('main'));
  ui.btnHowToPlayStart.addEventListener('click', startGame);
  ui.btnSettingsBack.addEventListener('click', () => openMenuView('main'));

  // Settings Controls
  ui.btnSettingSfx.addEventListener('click', toggleMute);
  ui.inputVolume.addEventListener('input', (e) => {
    audio.unlock();
    settings.volume = Number(e.target.value);
    audio.setVolume(settings.volume / 100);
    ui.volumeValue.textContent = `${settings.volume}%`;
    saveSettings();
  });
  ui.btnSettingShake.addEventListener('click', () => {
    settings.shake = !settings.shake;
    saveSettings();
    syncSettingsUI();
  });
  for (const btn of ui.diffButtons) {
    btn.addEventListener('click', () => {
      const diff = btn.dataset.difficulty;
      if (!DIFFICULTY_PROFILES[diff]) return;
      settings.difficulty = diff;
      saveSettings();
      syncSettingsUI();
    });
  }
  ui.btnResetBest.addEventListener('click', () => {
    bestScore = 0;
    localStorage.removeItem(STORAGE_KEY);
    ui.titleBestScore.textContent = '00000';
    ui.btnResetBest.textContent = 'CLEARED';
    setTimeout(() => {
      ui.btnResetBest.textContent = 'RESET';
    }, 1100);
  });

  // Pause, Stage Complete, Game Over & HUD Buttons
  ui.btnNextStage.addEventListener('click', () => {
    if (ui.btnNextStage.dataset.action === 'stage2') {
      loadStage2();
      state = 'playing';
      setOverlayVisibility();
    } else {
      currentStage = 1;
      startGame();
    }
  });
  ui.btnStageMenu.addEventListener('click', () => {
    currentStage = 1;
    returnToMainMenu();
  });
  ui.btnRestart.addEventListener('click', startGame);
  ui.btnRestartPause.addEventListener('click', startGame);
  ui.btnPauseMenu.addEventListener('click', returnToMainMenu);
  ui.btnGameOverMenu.addEventListener('click', returnToMainMenu);
  ui.btnResume.addEventListener('click', togglePause);
  ui.btnPause.addEventListener('click', togglePause);
  ui.btnMute.addEventListener('click', toggleMute);

  // ---------------------------------------------------------------------------
  // Boot & Main Loop
  // ---------------------------------------------------------------------------
  buildFloorCache();
  initFrostMotes();
  setupVaultEntities();
  handleResize();
  syncSettingsUI();
  setOverlayVisibility();

  let lastFrameTime = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    update(dt);
    render();

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
