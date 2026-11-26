function setVHProperty() {
    const vh = window.innerHeight * 0.01;
    document.documentElement.style.setProperty('--vh', `${vh}px`);
}
setVHProperty();
function handleViewportChange() {
    setVHProperty();
    if (typeof resizeCanvas === 'function') {
        resizeCanvas();
    }
}
window.addEventListener('resize', handleViewportChange);
window.addEventListener('orientationchange', handleViewportChange);
if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    let ticking = false;
    let lastHeight = window.innerHeight;
    window.addEventListener('scroll', () => {
        if (!ticking) {
            window.requestAnimationFrame(() => {
                if (Math.abs(window.innerHeight - lastHeight) > 5) {
                    handleViewportChange();
                    lastHeight = window.innerHeight;
                }
                ticking = false;
            });
            ticking = true;
        }
    }, { passive: true });
    window.addEventListener('focus', handleViewportChange, { passive: true });
    window.addEventListener('blur', handleViewportChange, { passive: true });
}
const isMobileDevice = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
const defaultConfig = {
    gravity: isMobileDevice ? 0.7 : 0.8,      
    jump: -10,                                 
    birdSize: 100,
    birdWidth: 100,
    birdHeight: 75,
    pipeWidth: 140,
    pipeGap: 200,
    pipeSpeed: 5,
    coinSize: 90,
    enemySize: 100,
    enemySpeed: 3,
    enemySpawnTime: 10000,
};
const CONFIG = window.DESIGN_CONFIG ? {
    ...defaultConfig,
    birdSize: window.DESIGN_CONFIG.birdSize || defaultConfig.birdSize,
    birdWidth: window.DESIGN_CONFIG.birdWidth || defaultConfig.birdWidth,
    birdHeight: window.DESIGN_CONFIG.birdHeight || defaultConfig.birdHeight,
    pipeWidth: window.DESIGN_CONFIG.pipeWidth || defaultConfig.pipeWidth,
    coinSize: window.DESIGN_CONFIG.coinSize || defaultConfig.coinSize,
    enemySize: window.DESIGN_CONFIG.enemySize || defaultConfig.enemySize,
} : defaultConfig;
let supabaseClient = null;
if (typeof window !== 'undefined' && window.supabase && window.SUPABASE_URL && window.SUPABASE_ANON_KEY && 
    window.SUPABASE_URL !== 'YOUR_SUPABASE_URL_HERE' && 
    window.SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY_HERE') {
    supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
}
let canvas, ctx;
let gameState = 'splash';
let score = 0;
let highscore = 0;
let coins = 0;
let candlesPassed = 0;   // candle pairs flown through (+1 each)
let distanceM = 0;       // distance travelled, shown live and on game over
let distancePoints = 0;  // +1 score for every 10 m flown
const METERS_PER_POINT = 10;
const COIN_BONUS = 5;
// Game pacing (boss, power-ups, speed, gap) follows distance, not score,
// so collecting coins doesn't make the game harder. ~25 m per step.
function pace() { return distanceM / 25; }
// ---- Special items -----------------------------------------------------------
// Turbo Boost, Guardian Angel, Wipeout and Slow Motion. They spawn inside an
// opening so they're reachable, and are drawn in code on their own layer.
const ITEM_TYPES = {
    turbo:      { label: 'TURBO',   banner: 'TURBO BOOST!',   color: '#FF9A3C', glow: 'rgba(255,150,60,',  weight: 3 },
    angel:      { label: 'ANGEL',   banner: 'GUARDIAN ANGEL', color: '#FFE48A', glow: 'rgba(255,235,150,', weight: 3 },
    wipeout:    { label: 'WIPEOUT', banner: 'WIPEOUT!',       color: '#FF5C7A', glow: 'rgba(255,90,120,',  weight: 2 },
    slowMotion: { label: 'SLOW-MO', banner: 'SLOW MOTION',    color: '#62D0FF', glow: 'rgba(98,208,255,',  weight: 2 }
};
const TURBO_FRAMES = 260;   // ~4 s
const GRACE_FRAMES = 90;    // ~1.5 s blinking invulnerability
let turboFrames = 0, graceFrames = 0, angelShield = false, noSpawnFrames = 0;
let itemDue = false, lastItemPace = 0;
let particles = [];
let banner = null;
let fxLayer = null, fxCtx = null, fxDpr = 1;

function resetSpecials() {
    turboFrames = 0; graceFrames = 0; angelShield = false; noSpawnFrames = 0;
    itemDue = false; lastItemPace = 0; particles = []; banner = null;
    if (fxCtx && fxLayer) fxCtx.clearRect(0, 0, fxLayer.width, fxLayer.height);
}
function isInvulnerable() { return turboFrames > 0 || graceFrames > 0; }
// A fatal hit: returns true if something saved the rocket
function absorbHit() {
    if (isInvulnerable()) return true;
    if (angelShield) {
        angelShield = false;
        graceFrames = GRACE_FRAMES;
        bird.velocity = -7;
        burst(bird.x, bird.y - bird.height * 0.4, ['#FFF6C8', '#FFE48A', '#FFFFFF'], 34, 7);
        showBanner('SAVED!', '#FFE48A');
        playSound('hit');
        return true;
    }
    return false;
}
function pickItemType() {
    const pool = Object.entries(ITEM_TYPES).filter(([t]) => !(t === 'angel' && angelShield));
    let roll = Math.random() * pool.reduce((n, [, v]) => n + v.weight, 0);
    for (const [t, v] of pool) { if ((roll -= v.weight) <= 0) return t; }
    return 'turbo';
}
function activateItem(type) {
    const def = ITEM_TYPES[type] || ITEM_TYPES.turbo;
    showBanner(def.banner, def.color);
    burst(bird.x, bird.y, [def.color, '#FFFFFF'], 22, 5);
    playSound('coin');
    if (type === 'turbo') turboFrames = TURBO_FRAMES;
    else if (type === 'angel') angelShield = true;
    else if (type === 'wipeout') wipeOut();
    else activateSlowMotion();
}
function smashRects(rects, colors) {
    rects.forEach(r => {
        const n = Math.min(26, 6 + Math.round(r.height / 30));
        for (let k = 0; k < n; k++) {
            burst(r.x + Math.random() * r.width, r.y + Math.random() * r.height, colors, 2, 6);
        }
    });
}
function wipeOut() {
    let cleared = 0;
    for (let i = pipes.length - 1; i >= 0; i--) {
        if (pipes[i].x > canvas.width + 40) continue;
        smashRects(candleRects(pipes[i]), ['#F2425A', '#19C29A', '#FFFFFF', '#FFD45C']);
        pipes.splice(i, 1);
        cleared++;
    }
    for (let i = enemies.length - 1; i >= 0; i--) {
        if (enemies[i].x > canvas.width) continue;
        burst(enemies[i].x + CONFIG.enemySize / 2, enemies[i].y, ['#FFB347', '#FFFFFF', '#FF5C7A'], 26, 7);
        enemies.splice(i, 1);
        cleared++;
    }
    noSpawnFrames = 80;
    flashFrames = 10;
    if (cleared > 0) {
        score += cleared * 2;
        updateBigScore();
        showPassPopup('+' + cleared * 2, '#FF8FA3');
    }
    playSound('hit');
}
let flashFrames = 0;
function showBanner(text, color) { banner = { text, color, frames: 0, max: 80 }; }
function burst(x, y, colors, count, speed) {
    for (let k = 0; k < count; k++) {
        const a = Math.random() * Math.PI * 2, v = (0.4 + Math.random()) * speed;
        particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, life: 0,
            max: 28 + Math.random() * 22, size: 3 + Math.random() * 4,
            color: colors[(Math.random() * colors.length) | 0], gravity: 0.18 });
    }
}
function nextGapCenter() {
    const ahead = pipes.filter(p => p.x + (p.width || CONFIG.pipeWidth) > bird.x - 10).sort((a, b) => a.x - b.x)[0];
    return ahead ? ahead.topHeight + (ahead.gap || CONFIG.pipeGap) / 2 : flyArea / 2;
}
// Runs inside update(), after the bird has moved
function updateSpecials() {
    if (turboFrames > 0) {
        turboFrames--;
        // Hold altitude and glide toward the next opening
        bird.y -= bird.velocity;
        bird.velocity = 0;
        bird.y += (nextGapCenter() - bird.y) * 0.1;
        bird.rotation += (-4 - bird.rotation) * 0.3;
        for (let k = 0; k < 3; k++) {
            particles.push({ x: bird.x - bird.width * 0.42, y: bird.y + bird.height * 0.12 + (Math.random() - 0.5) * 14,
                vx: -6 - Math.random() * 6, vy: (Math.random() - 0.5) * 1.5, life: 0, max: 14 + Math.random() * 10,
                size: 5 + Math.random() * 6, color: ['#FFE07A', '#FF9A3C', '#FF5C3C'][(Math.random() * 3) | 0], gravity: 0 });
        }
        if (turboFrames === 0) graceFrames = GRACE_FRAMES;
    } else if (graceFrames > 0) {
        graceFrames--;
    }
    if (noSpawnFrames > 0) noSpawnFrames--;
    if (flashFrames > 0) flashFrames--;
    for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx; p.y += p.vy; p.vy += p.gravity; p.life++;
        if (p.life >= p.max) particles.splice(i, 1);
    }
    if (particles.length > 600) particles.splice(0, particles.length - 600);
    if (banner && ++banner.frames >= banner.max) banner = null;
}
function getFxLayer() {
    const flyarea = document.getElementById('flyarea');
    if (!fxLayer) {
        fxLayer = document.createElement('canvas');
        fxLayer.id = 'fxCanvas';
        Object.assign(fxLayer.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
            pointerEvents: 'none', zIndex: '60' });
        flyarea.appendChild(fxLayer);
        fxCtx = fxLayer.getContext('2d');
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = flyarea.offsetWidth, h = flyarea.offsetHeight;
    if (fxLayer.width !== Math.round(w * dpr) || fxLayer.height !== Math.round(h * dpr)) {
        fxLayer.width = Math.round(w * dpr); fxLayer.height = Math.round(h * dpr); fxDpr = dpr;
    }
    fxCtx.setTransform(fxDpr, 0, 0, fxDpr, 0, 0);
    return fxCtx;
}
function drawItemIcon(c, type, x, y, R, t) {
    const def = ITEM_TYPES[type] || ITEM_TYPES.turbo;
    c.save();
    c.translate(x, y);
    // Badge
    c.shadowColor = def.glow + (0.55 + 0.3 * Math.sin(t / 8)) + ')';
    c.shadowBlur = R * 0.9;
    c.fillStyle = '#17163F';
    c.beginPath(); c.arc(0, 0, R, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
    c.lineWidth = Math.max(3, R * 0.12);
    c.strokeStyle = def.color;
    c.stroke();
    c.lineWidth = Math.max(2, R * 0.06);
    c.strokeStyle = '#0B0A24';
    c.beginPath(); c.arc(0, 0, R + c.lineWidth * 1.4, 0, Math.PI * 2); c.stroke();
    const s = R / 30;
    c.lineJoin = 'round';
    if (type === 'turbo') {
        c.fillStyle = '#FFD24A'; c.strokeStyle = '#B3460F'; c.lineWidth = 3 * s;
        c.beginPath();
        [[4, -20], [-12, 3], [-2, 3], [-6, 20], [12, -4], [2, -4], [6, -20]].forEach(([px, py], k) =>
            k ? c.lineTo(px * s, py * s) : c.moveTo(px * s, py * s));
        c.closePath(); c.fill(); c.stroke();
    } else if (type === 'angel') {
        c.fillStyle = '#FFFFFF'; c.strokeStyle = '#9FB8D8'; c.lineWidth = 2 * s;
        [-1, 1].forEach(dir => {
            c.beginPath();
            c.moveTo(2 * dir * s, 6 * s);
            c.quadraticCurveTo(22 * dir * s, 4 * s, 20 * dir * s, -10 * s);
            c.quadraticCurveTo(14 * dir * s, -2 * s, 10 * dir * s, -6 * s);
            c.quadraticCurveTo(8 * dir * s, 2 * s, 2 * dir * s, 6 * s);
            c.fill(); c.stroke();
        });
        c.strokeStyle = '#FFD24A'; c.lineWidth = 3.5 * s;
        c.beginPath(); c.ellipse(0, -14 * s, 10 * s, 4 * s, 0, 0, Math.PI * 2); c.stroke();
        c.fillStyle = '#FFE9B8';
        c.beginPath(); c.arc(0, 4 * s, 5 * s, 0, Math.PI * 2); c.fill();
    } else if (type === 'wipeout') {
        c.fillStyle = '#2B2B3A'; c.strokeStyle = '#000000'; c.lineWidth = 2 * s;
        c.beginPath(); c.arc(-2 * s, 4 * s, 13 * s, 0, Math.PI * 2); c.fill(); c.stroke();
        c.fillStyle = 'rgba(255,255,255,0.35)';
        c.beginPath(); c.arc(-7 * s, -1 * s, 4 * s, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#5A5A70'; c.fillRect(4 * s, -12 * s, 7 * s, 6 * s);
        c.strokeStyle = '#C9A26B'; c.lineWidth = 2.5 * s;
        c.beginPath(); c.moveTo(8 * s, -12 * s); c.quadraticCurveTo(12 * s, -20 * s, 16 * s, -17 * s); c.stroke();
        const spark = 3 + 2 * Math.sin(t / 3);
        c.fillStyle = '#FFE07A';
        c.beginPath(); c.arc(16 * s, -18 * s, spark * s, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#FF5C3C';
        c.beginPath(); c.arc(16 * s, -18 * s, spark * 0.5 * s, 0, Math.PI * 2); c.fill();
    } else {
        c.fillStyle = '#9FE8FF'; c.strokeStyle = '#1C6E9A'; c.lineWidth = 2.5 * s;
        c.beginPath(); c.moveTo(-11 * s, -17 * s); c.lineTo(11 * s, -17 * s); c.lineTo(0, 0); c.closePath(); c.fill(); c.stroke();
        c.beginPath(); c.moveTo(-11 * s, 17 * s); c.lineTo(11 * s, 17 * s); c.lineTo(0, 0); c.closePath(); c.fill(); c.stroke();
        c.fillStyle = '#FFD24A';
        c.fillRect(-4 * s, 10 * s, 8 * s, 5 * s);
    }
    c.restore();
    // Label
    c.font = `${Math.max(7, Math.round(R * 0.26))}px 'Press Start 2P', monospace`;
    c.textAlign = 'center'; c.textBaseline = 'top';
    c.fillStyle = 'rgba(0,0,0,0.6)'; c.fillText(def.label, x + 1, y + R + 9);
    c.fillStyle = def.color; c.fillText(def.label, x, y + R + 8);
}
function drawStatusRow(c, x, y, type, frac, text) {
    const def = ITEM_TYPES[type];
    drawItemIcon(c, type, x + 12, y + 12, 12, frames);
    c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(x + 30, y + 7, 80, 10);
    c.fillStyle = def.color; c.fillRect(x + 30, y + 7, 80 * frac, 10);
    c.strokeStyle = '#0B0A24'; c.lineWidth = 2; c.strokeRect(x + 30, y + 7, 80, 10);
    if (text) {
        c.font = "8px 'Press Start 2P', monospace"; c.textAlign = 'left'; c.textBaseline = 'middle';
        c.fillStyle = '#17163F'; c.fillText(text, x + 34, y + 12.5);
    }
}
// Draws items, particles, the rocket's aura, active-effect timers and banners
function drawFx() {
    const c = getFxLayer();
    const W = fxLayer.width / fxDpr, H = fxLayer.height / fxDpr;
    c.clearRect(0, 0, W, H);
    if (gameState !== 'playing' && gameState !== 'gameOver') return;
    const mobile = window.innerWidth <= 600;
    // Items
    powerUps.forEach(pu => {
        const R = (pu.size || 70) / 2;
        drawItemIcon(c, pu.type, pu.x, pu.y + Math.sin(frames / 10 + (pu.bob || 0)) * 5, R, frames);
    });
    // Turbo speed lines
    if (turboFrames > 0) {
        c.strokeStyle = 'rgba(255,255,255,0.18)'; c.lineWidth = 2;
        for (let k = 0; k < 14; k++) {
            const ly = (k * 97 + frames * 3) % H, lx = W - ((frames * 38 + k * 211) % (W + 300));
            c.beginPath(); c.moveTo(lx, ly); c.lineTo(lx + 120 + (k % 3) * 60, ly); c.stroke();
        }
    }
    // Particles
    particles.forEach(p => {
        const a = 1 - p.life / p.max;
        c.globalAlpha = Math.max(0, a);
        c.fillStyle = p.color;
        const sz = p.size * (0.5 + a * 0.5);
        c.fillRect(Math.round(p.x - sz / 2), Math.round(p.y - sz / 2), Math.round(sz), Math.round(sz));
    });
    c.globalAlpha = 1;
    // Rocket aura
    if (gameState === 'playing') {
        if (turboFrames > 0) {
            const g = c.createRadialGradient(bird.x, bird.y, 4, bird.x, bird.y, bird.width * 0.8);
            g.addColorStop(0, 'rgba(255,170,70,0.35)'); g.addColorStop(1, 'rgba(255,170,70,0)');
            c.fillStyle = g; c.beginPath(); c.arc(bird.x, bird.y, bird.width * 0.8, 0, Math.PI * 2); c.fill();
        }
        if (angelShield) {
            const hy = bird.y - bird.height * 0.52 + Math.sin(frames / 8) * 3;
            c.save();
            c.shadowColor = 'rgba(255,230,140,0.9)'; c.shadowBlur = 12;
            c.strokeStyle = '#FFD24A'; c.lineWidth = Math.max(3, bird.width * 0.04);
            c.beginPath(); c.ellipse(bird.x + bird.width * 0.08, hy, bird.width * 0.2, bird.width * 0.07, 0, 0, Math.PI * 2); c.stroke();
            c.restore();
            const g = c.createRadialGradient(bird.x, bird.y, 6, bird.x, bird.y, bird.width * 0.75);
            g.addColorStop(0, 'rgba(255,250,220,0.18)'); g.addColorStop(1, 'rgba(255,250,220,0)');
            c.fillStyle = g; c.beginPath(); c.arc(bird.x, bird.y, bird.width * 0.75, 0, Math.PI * 2); c.fill();
        }
    }
    // Wipeout flash
    if (flashFrames > 0) {
        c.fillStyle = `rgba(255,255,255,${flashFrames / 14})`;
        c.fillRect(0, 0, W, H);
    }
    // Active effects, top-left
    if (gameState === 'playing') {
        let row = 0;
        const x0 = mobile ? 10 : 18, y0 = mobile ? 12 : 18;
        if (turboFrames > 0) drawStatusRow(c, x0, y0 + 30 * row++, 'turbo', turboFrames / TURBO_FRAMES);
        if (slowMotionActive) drawStatusRow(c, x0, y0 + 30 * row++, 'slowMotion', Math.max(0, slowMotionEndTime - Date.now()) / 3000);
        if (angelShield) drawStatusRow(c, x0, y0 + 30 * row++, 'angel', 1, 'READY');
    }
    // Banner
    if (banner) {
        const t = banner.frames / banner.max;
        const pop = t < 0.15 ? 0.6 + (t / 0.15) * 0.5 : 1.1 - Math.min(0.1, (t - 0.15));
        c.save();
        c.globalAlpha = t > 0.75 ? (1 - t) / 0.25 : 1;
        c.translate(W / 2, H * 0.3);
        c.scale(pop, pop);
        c.font = `${mobile ? 16 : 24}px 'Press Start 2P', monospace`;
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillStyle = 'rgba(0,0,0,0.7)'; c.fillText(banner.text, 3, 3);
        c.fillStyle = banner.color; c.fillText(banner.text, 0, 0);
        c.restore();
    }
}
let frames = 0;
let gameStartTime = 0;
let lastDisplayedScore = -1; 
let imagesLoaded = false;
let isPaused = false;
let bird = {
    x: 60,
    y: 200,
    velocity: 0,
    width: window.DESIGN_CONFIG?.birdWidth || 100,
    height: window.DESIGN_CONFIG?.birdHeight || 75,
    rotation: 0,
    targetRotation: 0, 
    frame: 0
};
let pipes = [];
let gameCoins = [];
let enemies = [];
let powerUps = []; 
let slowMotionActive = false;
let slowMotionEndTime = 0;
let lastPowerUpScore = 0;
let pipeSpawnCounter = 0;
let bossActive = false;
let boss = null;
let bossHealth = 0;
let bossMaxHealth = 0;
let lastBossScore = 0;
let lastGapTop = null; // previous opening, so the next one stays reachable
const images = {
    bird: new Image(),
    pipeUp: new Image(),
    pipeDown: new Image(),
    pipe: new Image(),
    coin: new Image(),
    enemies: [],
    fontBig: [],
    fontSmall: [],
    medals: {
        bronze: new Image(),
        silver: new Image(),
        gold: new Image(),
        platinum: new Image()
    },
    pipeTopFrames: [],
    pipeBottomFrames: []
};
const bossOrder = [
    'BEAR.gif',
    'ELIZABETH WARREN.gif',
    'SAM BANKMAN-FRIED.gif',
    'NANCY PELOSI.gif',
    'JIM CRAMER.gif',
    'GARY GENSLER.gif'
];
let currentBossIndex = 0; 
for (let i = 0; i <= 9; i++) {
    images.fontBig[i] = new Image();
    images.fontBig[i].src = `assets/fonts/big/${i}.png`;
    images.fontSmall[i] = new Image();
    images.fontSmall[i].src = `assets/fonts/small/${i}.png`;
}
images.medals.bronze.src = 'assets/medals/bronze.png';
images.medals.silver.src = 'assets/medals/silver.png';
images.medals.gold.src = 'assets/medals/gold.png';
images.medals.platinum.src = 'assets/medals/platinum.png';
const sounds = {
    jump: new Audio('assets/sounds/sfx_wing2.ogg'),
    score: new Audio('assets/sounds/sfx_point.ogg'),
    hit: new Audio('assets/sounds/sfx_hit.ogg'),
    die: new Audio('assets/sounds/sfx_die.ogg'),
    swoosh: new Audio('assets/sounds/sfx_swooshing.ogg'),
    bossShoot: new Audio('assets/sounds/Fire 5.mp3'), 
    bossHit: new Audio('assets/sounds/sfx_hit.ogg'), 
    bossDefeat: new Audio('assets/sounds/sfx_swooshing.ogg'), 
    gameOver: new Audio('assets/sounds/Game Over.mp3'), 
    soundtrack: new Audio('assets/sounds/soundtrack.mp3')
};
sounds.soundtrack.loop = true;
sounds.soundtrack.volume = 0.15; 
Object.values(sounds).forEach(sound => {
    if (sound) {
        sound.volume = 0.3;
        sound.addEventListener('error', () => {
        });
    }
});
if (sounds.bossShoot) sounds.bossShoot.volume = 0.15;
let soundEnabled = true;
let musicEnabled = true;
let flyArea = 420;
let pixelPerfectCollision = true;
let masksPrecomputed = false;
const isDesktop = window.innerWidth > 1024;
const gameSpeedMultiplier = isDesktop ? 2.0 : 1.0;
const targetFPS = isDesktop ? 70 : 60;
function loadImages() {
    const CANDLESTICK_FRAME_COUNT = 0; // candles are drawn in code (see drawCandle)
    let loadedCount = 0;
    const totalImages = 2 + bossOrder.length + (CANDLESTICK_FRAME_COUNT * 2);
    const onImageLoad = () => {
        loadedCount++;
        if (loadedCount === totalImages) {
            imagesLoaded = true;
            precomputeCollisionMasks();
        }
    };
    const createHiddenImage = (src) => {
        const img = document.createElement('img');
        img.src = src;
        img.style.display = 'none';
        document.body.appendChild(img);
        return img;
    };
    images.bird = createHiddenImage('assets/characters/MAIN CHARACTER.gif');
    images.bird.onload = onImageLoad;
    images.coin = createHiddenImage('assets/items/COIN.gif');
    images.coin.onload = onImageLoad;
    for (let i = 0; i < CANDLESTICK_FRAME_COUNT; i++) {
        const frameNum = String(i).padStart(2, '0');
        const topFrame = createHiddenImage(`assets/candlesticks/top/frame_${frameNum}_delay-0.1s.gif`);
        topFrame.onload = onImageLoad;
        images.pipeTopFrames.push(topFrame);
        const bottomFrame = createHiddenImage(`assets/candlesticks/bottom/frame_${frameNum}_delay-0.1s.gif`);
        bottomFrame.onload = onImageLoad;
        images.pipeBottomFrames.push(bottomFrame);
    }
    images.pipeUp = images.pipeBottomFrames[0];
    images.pipeDown = images.pipeTopFrames[0];
    images.pipe = images.pipeTopFrames[0];
    bossOrder.forEach(char => {
        const img = createHiddenImage(`assets/characters/enemies/${char}`);
        img.onload = onImageLoad;
        images.enemies.push(img);
    });
}
async function precomputeCollisionMasks() {
    if (!window.collisionSystem) {
        masksPrecomputed = false;
        return;
    }
    try {
        await window.collisionSystem.precomputeMasks('bird', images.bird, {
            frameCount: 6,
            frameDuration: 100,
            alphaThreshold: 30
        });
        const pipeTopMasks = [];
        const pipeBottomMasks = [];
        for (let i = 0; i < images.pipeTopFrames.length; i++) {
            const topFrame = images.pipeTopFrames[i];
            const bottomFrame = images.pipeBottomFrames[i];
            if (!topFrame.complete) await new Promise(resolve => topFrame.onload = resolve);
            if (!bottomFrame.complete) await new Promise(resolve => bottomFrame.onload = resolve);
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            canvas.width = topFrame.naturalWidth || 200;
            canvas.height = topFrame.naturalHeight || 200;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(topFrame, 0, 0);
            const topImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const topMask = window.collisionSystem.generateCollisionMask(topImageData, 200);
            const topBbox = window.collisionSystem.generateBoundingBox(topImageData, 200);
            pipeTopMasks.push({
                mask: topMask,
                bbox: topBbox,
                width: canvas.width,
                height: canvas.height
            });
            canvas.width = bottomFrame.naturalWidth || 200;
            canvas.height = bottomFrame.naturalHeight || 200;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(bottomFrame, 0, 0);
            const bottomImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const bottomMask = window.collisionSystem.generateCollisionMask(bottomImageData, 200);
            const bottomBbox = window.collisionSystem.generateBoundingBox(bottomImageData, 200);
            pipeBottomMasks.push({
                mask: bottomMask,
                bbox: bottomBbox,
                width: canvas.width,
                height: canvas.height
            });
        }
        window.collisionSystem.masks.set('pipeDown', pipeTopMasks);
        window.collisionSystem.masks.set('pipeUp', pipeBottomMasks);
        await window.collisionSystem.precomputeMasks('coin', images.coin, {
            frameCount: 6,
            frameDuration: 100,
            alphaThreshold: 50
        });
        for (let i = 0; i < images.enemies.length; i++) {
            await window.collisionSystem.precomputeMasks(`enemy_${i}`, images.enemies[i], {
                frameCount: 4,
                frameDuration: 150,
                alphaThreshold: 50
            });
        }
        masksPrecomputed = true;
    } catch (error) {
        masksPrecomputed = false;
    }
}
function getHighScore() {
    const saved = localStorage.getItem('flappyBirdHighScore');
    return saved ? parseInt(saved) : 0;
}
function saveHighScore() {
    localStorage.setItem('flappyBirdHighScore', highscore);
}
document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    return false;
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'F12' || 
        (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'J' || e.key === 'C')) ||
        (e.ctrlKey && e.key === 'u')) {
        e.preventDefault();
        return false;
    }
});
window.onload = function() {
    canvas = document.getElementById('gameCanvas');
    ctx = canvas.getContext('2d');
    loadImages();
    highscore = getHighScore();
    initHTMLElements();
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('keydown', handleKeyPress);
    if ('ontouchstart' in window) {
        document.addEventListener('touchstart', handleTouch, { passive: false });
    } else {
        document.addEventListener('mousedown', handleClick);
        document.getElementById('splash').addEventListener('click', startGame);
    }
    const isTouchDevice = 'ontouchstart' in window;
    const eventType = isTouchDevice ? 'touchend' : 'click';
    document.getElementById('startplaybutton').addEventListener(eventType, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (gameState === 'start') {
            showGetReady();
        }
    });
    document.getElementById('replay').addEventListener(eventType, (e) => {
        e.preventDefault();
        showGetReady();
    });
    document.getElementById('sharebutton').addEventListener(eventType, (e) => {
        e.preventDefault();
        shareScore();
    });
    document.getElementById('buylongbutton').addEventListener(eventType, (e) => {
        e.preventDefault();
        buyLong();
    });
    const submitBtn = document.getElementById('submitNameBtn');
    submitBtn.addEventListener(eventType, async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await handleNameSubmit();
    });
    if (isTouchDevice) {
        submitBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await handleNameSubmit();
        });
    }
    document.getElementById('playerNameInput').addEventListener('keypress', async (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            await handleNameSubmit();
        }
    });
    const setupScrollableArea = (selector) => {
        const areas = document.querySelectorAll(selector);
        areas.forEach(area => {
            area.addEventListener('touchstart', (e) => {
                e.stopPropagation();
            }, { passive: true });
            area.addEventListener('touchmove', (e) => {
                e.stopPropagation();
            }, { passive: true });
            area.addEventListener('touchend', (e) => {
                e.stopPropagation();
            }, { passive: true });
        });
    };
    setupScrollableArea('.leaderboard-scroll');
    setupScrollableArea('#scoreboard');
    setupScrollableArea('#leaderboard-container');
    setupScrollableArea('#leaderboardTable');
    document.getElementById('musicToggle').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleMusic();
    });
    document.getElementById('soundToggle').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleSound();
    });
    document.getElementById('scoreboardMusicToggle').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleMusic();
    });
    document.getElementById('scoreboardSfxToggle').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleSound();
    });
    document.getElementById('pauseButton').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePause();
    });
    document.getElementById('resumeButton').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePause();
    });
    const musicBtn = document.getElementById('musicToggle');
    const musicText = musicBtn.querySelector('.music-text');
    const soundBtn = document.getElementById('soundToggle');
    const soundText = soundBtn.querySelector('.sound-text');
    if (musicEnabled) {
        musicText.textContent = 'ON';
        musicText.style.color = '#46DDB1';
        musicBtn.classList.remove('off');
    } else {
        musicText.textContent = 'OFF';
        musicText.style.color = '#999';
        musicBtn.classList.add('off');
    }
    if (soundEnabled) {
        soundText.textContent = 'ON';
        soundText.style.color = '#46DDB1';
        soundBtn.classList.remove('off');
    } else {
        soundText.textContent = 'OFF';
        soundText.style.color = '#999';
        soundBtn.classList.add('off');
    }
    showStartScreen();
    gameLoop();
};
function resizeCanvas() {
    const flyarea = document.getElementById('flyarea');
    canvas.width = flyarea.offsetWidth;
    canvas.height = flyarea.offsetHeight;
    flyArea = flyarea.offsetHeight;
    const isMobile = window.innerWidth <= 600;
    const baseWidth = window.DESIGN_CONFIG?.birdWidth || 120;
    const baseHeight = window.DESIGN_CONFIG?.birdHeight || 90;
    if (isMobile) {
        bird.width = baseWidth * 0.7;
        bird.height = baseHeight * 0.7;
    } else {
        bird.width = baseWidth;
        bird.height = baseHeight;
    }
    if (gameState === 'start' || gameState === 'getready' || gameState === 'playing') {
        bird.x = canvas.width * 0.2;
    }
}
function showStartScreen() {
    gameState = 'start';
    isPaused = false;
    score = 0;
    lastDisplayedScore = -1; 
    coins = 0;
    candlesPassed = 0;
    distanceM = 0;
    distancePoints = 0;
    frames = 0;
    pipes = [];
    gameCoins = [];
    enemies = [];
    powerUps = [];
    bossActive = false;
    boss = null;
    bossHealth = 0;
    lastBossScore = 0;
    lastGapTop = null;
    slowMotionActive = false;
    resetSpecials();
    slowMotionEndTime = 0;
    lastPowerUpScore = 0;
    pipeSpawnCounter = 0;
    currentBossIndex = 0;
    if (sounds.soundtrack) {
        sounds.soundtrack.pause();
        sounds.soundtrack.currentTime = 0;
    }
    document.getElementById('gameControls').style.display = 'none';
    document.getElementById('pauseOverlay').style.display = 'none';
    cleanupHTMLElements();
    bird.x = canvas.width * 0.2;
    bird.y = 200;
    bird.velocity = 0;
    bird.rotation = 0;
    bird.targetRotation = 0;
    if (htmlElements.bird) {
        htmlElements.bird.style.opacity = '0';
        htmlElements.bird.style.display = 'none';
        htmlElements.bird.style.visibility = 'hidden';
        htmlElements.bird.style.width = '0px';
        htmlElements.bird.style.height = '0px';
        htmlElements.bird.style.transform = 'rotate(0deg)';
    }
    const startScreen = document.getElementById('startscreen');
    startScreen.style.opacity = '1';
    startScreen.style.display = 'flex';
    startScreen.classList.add('active');
    document.getElementById('splash').style.display = 'none';
    document.getElementById('splash').classList.remove('active');
    document.getElementById('scoreboard').style.display = 'none';
    document.getElementById('bigscore').style.display = 'none';
    displayStartLeaderboard();
    document.querySelectorAll('.animated').forEach(el => {
        el.classList.remove('paused');
    });
    playSound('swoosh');
}
function showGetReady() {
    gameState = 'getready';
    isPaused = false;
    score = 0;
    lastDisplayedScore = -1;
    coins = 0;
    candlesPassed = 0;
    distanceM = 0;
    distancePoints = 0;
    frames = 0;
    pipes = [];
    gameCoins = [];
    enemies = [];
    powerUps = [];
    bossActive = false;
    boss = null;
    bossHealth = 0;
    lastBossScore = 0;
    lastGapTop = null;
    slowMotionActive = false;
    resetSpecials();
    slowMotionEndTime = 0;
    lastPowerUpScore = 0;
    pipeSpawnCounter = 0;
    currentBossIndex = 0;
    cleanupHTMLElements();
    if (sounds.soundtrack) {
        sounds.soundtrack.pause();
        sounds.soundtrack.currentTime = 0;
    }
    document.getElementById('gameControls').style.display = 'none';
    document.getElementById('pauseOverlay').style.display = 'none';
    document.getElementById('bigscore').style.display = 'none';
    bird.x = canvas.width * 0.2;
    bird.y = 200;
    bird.velocity = 0;
    bird.rotation = 0;
    bird.targetRotation = 0;
    if (htmlElements.bird) {
        htmlElements.bird.style.opacity = '0';
        htmlElements.bird.style.display = 'none';
        htmlElements.bird.style.visibility = 'hidden';
        htmlElements.bird.style.width = '0px';
        htmlElements.bird.style.height = '0px';
        htmlElements.bird.style.transform = 'rotate(0deg)';
    }
    const startScreen = document.getElementById('startscreen');
    startScreen.style.opacity = '0';
    startScreen.classList.remove('active');
    setTimeout(() => {
        startScreen.style.display = 'none';
    }, 500);
    const scoreboard = document.getElementById('scoreboard');
    scoreboard.style.opacity = '0';
    setTimeout(() => {
        scoreboard.style.display = 'none';
    }, 500);
    document.querySelectorAll('.animated').forEach(el => {
        el.classList.remove('paused');
    });
    const splashEl = document.getElementById('splash');
    splashEl.style.opacity = '1';
    splashEl.style.display = 'flex';
    splashEl.classList.add('active');
    playSound('swoosh');
}
function showSplash() {
    showStartScreen();
}
function cleanupHTMLElements() {
    htmlElements.pipes.forEach(elem => {
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    });
    htmlElements.pipes = [];
    if (candleCtx && candleLayer) candleCtx.clearRect(0, 0, candleLayer.width, candleLayer.height);
    htmlElements.coins.forEach(elem => {
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    });
    htmlElements.coins = [];
    htmlElements.enemies.forEach(elem => {
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    });
    htmlElements.enemies = [];
    if (htmlElements.boss && htmlElements.boss.parentNode) {
        htmlElements.boss.parentNode.removeChild(htmlElements.boss);
        htmlElements.boss = null;
    }
    powerUpElements.forEach(elem => {
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    });
    powerUpElements = [];
}
function startGame() {
    if (gameState !== 'getready') return;
    gameState = 'playing';
    gameStartTime = Date.now();
    isPaused = false;
    score = 0;
    coins = 0;
    candlesPassed = 0;
    distanceM = 0;
    distancePoints = 0;
    frames = 0;
    pipes = [];
    gameCoins = [];
    enemies = [];
    powerUps = [];
    bossActive = false;
    boss = null;
    bossHealth = 0;
    lastBossScore = 0;
    lastGapTop = null;
    if (htmlElements.boss && htmlElements.boss.parentNode) {
        htmlElements.boss.parentNode.removeChild(htmlElements.boss);
        htmlElements.boss = null;
    }
    slowMotionActive = false;
    resetSpecials();
    slowMotionEndTime = 0;
    lastPowerUpScore = 0;
    pipeSpawnCounter = 0;
    currentBossIndex = 0;
    bird.x = canvas.width * 0.2;
    bird.y = 200;
    bird.velocity = 0;
    bird.rotation = 0;
    bird.targetRotation = 0;
    const splashEl = document.getElementById('splash');
    splashEl.style.opacity = '0';
    splashEl.classList.remove('active');
    setTimeout(() => {
        splashEl.style.display = 'none';
    }, 500);
    document.getElementById('scoreboard').style.display = 'none';
    document.getElementById('bigscore').style.display = 'block';
    document.getElementById('gameControls').style.display = 'flex';
    document.getElementById('pauseOverlay').style.display = 'none';
    updateBigScore();
    updateHUD();
    playSound('swoosh');
    if (musicEnabled && sounds.soundtrack) {
        sounds.soundtrack.currentTime = 0;
        sounds.soundtrack.play().catch(e => {});
    }
}
function handleKeyPress(e) {
    if (e.code === 'Space') {
        e.preventDefault();
        if (gameState === 'playing' && !isPaused) {
            jump();
        } else if (gameState === 'start') {
            showGetReady();
        } else if (gameState === 'getready') {
            startGame();
        }
    }
    if (e.code === 'Escape') {
        e.preventDefault();
        if (gameState === 'playing') {
            togglePause();
        }
    }
}
let isTouchDevice = false;
function handleClick(e) {
    if (isTouchDevice) {
        return;
    }
    if (gameState === 'playing') {
        jump();
    }
}
let lastTouchTime = 0;
const touchDebounceDelay = 10; 
function handleTouch(e) {
    e.preventDefault(); 
    e.stopPropagation(); 
    if (gameState === 'playing') {
        jump();
    } else if (gameState === 'getready') {
        startGame();
    }
}
function jump() {
    bird.velocity = CONFIG.jump;
    playSound('jump');
}
let lastFrameTime = 0;
const frameDuration = 1000 / targetFPS;
function gameLoop(timestamp) {
    requestAnimationFrame(gameLoop);
    if (timestamp - lastFrameTime < frameDuration) {
        return;
    }
    lastFrameTime = timestamp;
    if (gameState === 'playing' && !isPaused) {
        update();
    }
    draw();
}
function update() {
    frames++;
    const speedMultiplier = 1 + (Math.floor(pace() / 50) * 0.04); 
    const baseSpeed = Math.min(CONFIG.pipeSpeed * speedMultiplier, CONFIG.pipeSpeed * 1.5); 
    const currentSpeed = baseSpeed * gameSpeedMultiplier; 
    const enemySpeedMultiplier = 1 + (Math.floor(pace() / 50) * 0.06); 
    const baseEnemySpeed = Math.min(CONFIG.enemySpeed * enemySpeedMultiplier, CONFIG.enemySpeed * 1.8); 
    const currentEnemySpeed = baseEnemySpeed * gameSpeedMultiplier; 
    const spawnRateMultiplier = Math.max(0.6, 1 - (Math.floor(pace() / 50) * 0.04)); 
    const pipeSpawnInterval = Math.floor(120 * spawnRateMultiplier); 
    const coinSpawnInterval = Math.floor(140 * spawnRateMultiplier); 
    const enemySpawnInterval = Math.floor(180 * spawnRateMultiplier); 
    bird.velocity += CONFIG.gravity;
    bird.y += bird.velocity;
    const targetRotation = Math.min(Math.max(bird.velocity * 3, -30), 90);
    bird.rotation += (targetRotation - bird.rotation) * 0.4;
    bird.frame = Math.floor((frames / 6) % 6);
    const groundLevel = flyArea;
    updateSpecials();
    if (bird.y + bird.height / 2 > groundLevel || bird.y - bird.height / 2 < 0) {
        if (absorbHit()) {
            const hitFloor = bird.y + bird.height / 2 > groundLevel;
            bird.y = Math.min(Math.max(bird.y, bird.height / 2), groundLevel - bird.height / 2);
            bird.velocity = hitFloor ? -8 : 2;
        } else {
            gameOver();
            return;
        }
    }
    if (pace() >= lastBossScore + 20 && !bossActive) {
        startBossFight();
    }
    // A special item every ~250 m (first after ~150 m), placed in the next opening
    if (!bossActive && !itemDue && pace() >= lastItemPace + (lastItemPace === 0 ? 6 : 10)) {
        itemDue = true;
        lastItemPace = pace();
    }
    const isMobile = window.innerWidth <= 600;
    const mobileSpawnMultiplier = isMobile ? 1.5 : 1.0; 
    const adjustedInterval = Math.max(pipeSpawnInterval * mobileSpawnMultiplier, 60);
    if (!bossActive && noSpawnFrames <= 0 && frames % Math.floor(adjustedInterval) === 0) {
        spawnPipe();
        if (pipeSpawnCounter % 2 === 0 && pace() >= 10) { 
            const clusterChance = isMobile ? 0.6 : 0.4; 
            const shouldCluster = Math.random() > clusterChance;
            if (shouldCluster) {
                const clusterSpacing = isMobile ? 700 : 650;
                const clusterSize = Math.random() > 0.5 ? 1 : 2; 
                for (let c = 0; c < clusterSize; c++) {
                    spawnPipe(true, (c + 1) * clusterSpacing);
                }
            }
        }
    }
    let effectiveSpeed = currentSpeed;
    let effectiveEnemySpeed = currentEnemySpeed;
    if (slowMotionActive) {
        effectiveSpeed = currentSpeed * 0.85; 
        effectiveEnemySpeed = currentEnemySpeed * 0.85;
    }
    if (turboFrames > 0) {
        effectiveSpeed *= 2.2;
        effectiveEnemySpeed *= 2.2;
    }
    updatePowerUps(effectiveSpeed);
    if (bossActive && boss) {
        updateBoss(effectiveSpeed);
    }
    // Same pace on every device: normalise out the desktop speed boost
    distanceM += effectiveSpeed / gameSpeedMultiplier / 25;
    const earned = Math.floor(distanceM / METERS_PER_POINT);
    if (earned > distancePoints) {
        score += earned - distancePoints;
        distancePoints = earned;
        updateBigScore();
    }
    for (let i = pipes.length - 1; i >= 0; i--) {
        pipes[i].x -= effectiveSpeed;
        if (!pipes[i].isStatic) {
            pipes[i].frame = Math.floor((frames / 6) % 20);
        } else {
            pipes[i].frame = pipes[i].staticFrame || 7;
        }
        const pipeWidth = pipes[i].width || CONFIG.pipeWidth;
        if (!pipes[i].passed && pipes[i].x + pipeWidth < bird.x) {
            pipes[i].passed = true;
            candlesPassed++;
        }
        if (pipes[i].x + pipeWidth < 0) {
            pipes.splice(i, 1);
            continue;
        }
        if (checkPipeCollision(pipes[i])) {
            if (turboFrames > 0) {
                // Turbo smashes straight through
                smashRects(candleRects(pipes[i]), ['#F2425A', '#19C29A', '#FFFFFF']);
                pipes.splice(i, 1);
                playSound('hit');
                continue;
            }
            if (!absorbHit()) {
                gameOver();
                return;
            }
        }
    }
    for (let i = gameCoins.length - 1; i >= 0; i--) {
        gameCoins[i].x -= effectiveSpeed;
        if (!gameCoins[i].frame) gameCoins[i].frame = 0;
        gameCoins[i].frame = Math.floor((frames / 6) % 6);
        if (gameCoins[i].x + CONFIG.coinSize < 0) {
            gameCoins.splice(i, 1);
            continue;
        }
        if (checkCoinCollision(gameCoins[i])) {
            coins++;
            score += COIN_BONUS;
            updateBigScore();
            showPassPopup('+' + COIN_BONUS, '#FFD45C');
            updateHUD();
            playSound('coin');
            gameCoins.splice(i, 1);
        }
    }
    for (let i = enemies.length - 1; i >= 0; i--) {
        if (!enemies[i].direction) {
            enemies[i].direction = Math.random() > 0.5 ? 1 : -1;
        }
        enemies[i].x -= effectiveSpeed;
        const baseVerticalSpeed = 0.8;
        const verticalSpeedIncrease = Math.floor(score / 100) * 0.15;
        const verticalSpeed = Math.min(baseVerticalSpeed + verticalSpeedIncrease, 2.3);
        enemies[i].y += enemies[i].direction * verticalSpeed;
        const topBound = 10;
        const bottomBound = flyArea - 10;
        if (enemies[i].y <= topBound) {
            enemies[i].direction = 1;
            enemies[i].y = topBound;
        } else if (enemies[i].y >= bottomBound) {
            enemies[i].direction = -1;
            enemies[i].y = bottomBound;
        }
        enemies[i].frame = Math.floor((frames / 9) % 4);
        if (enemies[i].x + CONFIG.enemySize < 0) {
            enemies.splice(i, 1);
            continue;
        }
        if (checkEnemyCollision(enemies[i])) {
            if (turboFrames > 0 || absorbHit()) {
                burst(enemies[i].x + CONFIG.enemySize / 2, enemies[i].y, ['#FFB347', '#FFFFFF', '#FF5C7A'], 24, 7);
                enemies.splice(i, 1);
                continue;
            }
            gameOver();
            return;
        }
    }
}
function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawPipesAsHTML();
    drawCoinsAsHTML();
    drawEnemiesAsHTML();
    drawPowerUps();
    if (bossActive && boss) {
        drawBossAsHTML();
        drawBossProjectiles();
        drawBossHealthBar();
    }
    drawSlowMotionIndicator();
    drawBirdAsHTML();
    if (htmlElements.bird && gameState === 'playing') {
        htmlElements.bird.style.opacity = graceFrames > 0 && Math.floor(frames / 5) % 2 ? '0.35' : '1';
        htmlElements.bird.style.filter = turboFrames > 0 ? 'drop-shadow(0 0 10px rgba(255,160,60,0.9))' : '';
    }
    updateDistanceMeter();
    drawFx();
}
let htmlElements = {
    bird: null,
    pipes: [],
    coins: [],
    enemies: [],
    boss: null
};
function initHTMLElements() {
    const flyarea = document.getElementById('flyarea');
    htmlElements.bird = document.createElement('img');
    htmlElements.bird.src = 'assets/characters/MAIN CHARACTER.gif';
    htmlElements.bird.style.position = 'absolute';
    htmlElements.bird.style.pointerEvents = 'none';
    htmlElements.bird.style.zIndex = '50';
    htmlElements.bird.style.display = 'none';
    htmlElements.bird.style.visibility = 'hidden';
    htmlElements.bird.style.opacity = '0';
    htmlElements.bird.style.width = '0px';
    htmlElements.bird.style.height = '0px';
    flyarea.appendChild(htmlElements.bird);
}
function drawBirdAsHTML() {
    if (!htmlElements.bird) return;
    if (gameState === 'start' || gameState === 'getready') {
        htmlElements.bird.style.display = 'none';
        htmlElements.bird.style.visibility = 'hidden';
        htmlElements.bird.style.opacity = '0';
        htmlElements.bird.style.width = '0px';
        htmlElements.bird.style.height = '0px';
        return;
    }
    if (gameState === 'gameOver') {
        htmlElements.bird.style.width = bird.width + 'px';
        htmlElements.bird.style.height = bird.height + 'px';
        htmlElements.bird.style.left = (bird.x - bird.width/2) + 'px';
        htmlElements.bird.style.top = (bird.y - bird.height/2) + 'px';
        return;
    }
    if (gameState === 'playing') {
        htmlElements.bird.style.display = 'block';
        htmlElements.bird.style.visibility = 'visible';
        htmlElements.bird.style.opacity = '1';
        htmlElements.bird.style.width = bird.width + 'px';
        htmlElements.bird.style.height = bird.height + 'px';
    } else {
        htmlElements.bird.style.display = 'none';
        htmlElements.bird.style.visibility = 'hidden';
        htmlElements.bird.style.opacity = '0';
        htmlElements.bird.style.width = '0px';
        htmlElements.bird.style.height = '0px';
    }
    htmlElements.bird.style.left = (bird.x - bird.width/2) + 'px';
    htmlElements.bird.style.top = (bird.y - bird.height/2) + 'px';
    htmlElements.bird.style.transform = `rotate(${bird.rotation}deg)`;
}
// ---- Candlestick obstacles -------------------------------------------------
// Drawn on their own high-DPI canvas so they stay crisp at any size. The
// hitbox (candleRects) is built from the exact same geometry that's drawn.
const CANDLE_COLORS = {
    up:   { base: '#19C29A', light: '#7DF2D2', dark: '#0B7A62', glow: 'rgba(60, 240, 190, ' },
    down: { base: '#F2425A', light: '#FF95A3', dark: '#A3233A', glow: 'rgba(255, 90, 110, ' }
};
const CANDLE_OUTLINE = '#120E2E';
let candleLayer = null, candleCtx = null, candleDpr = 1;
function getCandleLayer() {
    const flyarea = document.getElementById('flyarea');
    if (!candleLayer) {
        candleLayer = document.createElement('canvas');
        candleLayer.id = 'candleCanvas';
        Object.assign(candleLayer.style, {
            position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
            pointerEvents: 'none', zIndex: '10'
        });
        flyarea.appendChild(candleLayer);
        candleCtx = candleLayer.getContext('2d');
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = flyarea.offsetWidth, h = flyarea.offsetHeight;
    if (candleLayer.width !== Math.round(w * dpr) || candleLayer.height !== Math.round(h * dpr)) {
        candleLayer.width = Math.round(w * dpr);
        candleLayer.height = Math.round(h * dpr);
        candleDpr = dpr;
    }
    candleCtx.setTransform(candleDpr, 0, 0, candleDpr, 0, 0);
    candleCtx.imageSmoothingEnabled = false;
    return candleCtx;
}
// Animated candles "form" while they're still off to the right: the body
// grows away from the gap, so the edge you fly past is fixed from the start.
function candleGrowth(pipe) {
    if (pipe.isStatic) return 1;
    const startX = canvas.width, endX = canvas.width * 0.62;
    const t = (startX - pipe.x) / (startX - endX);
    const c = Math.max(0, Math.min(1, t));
    return 0.3 + 0.7 * (1 - Math.pow(1 - c, 3));
}
function candleGeometry(pipe) {
    const W = pipe.width || CONFIG.pipeWidth;
    const unit = Math.max(2, Math.round(W / 40));          // one "pixel" of the pixel-art
    const bodyW = Math.round(W * 0.46 / unit) * unit;
    const wickW = Math.max(unit * 2, Math.round(W * 0.08 / unit) * unit);
    const bodyX = Math.round(pipe.x + (W - bodyW) / 2);
    const wickX = Math.round(pipe.x + (W - wickW) / 2);
    const grow = candleGrowth(pipe);
    const gap = pipe.gap || CONFIG.pipeGap;
    const topEdge = Math.round(pipe.topHeight);             // bottom edge of the top candle
    const bottomEdge = Math.round(pipe.topHeight + gap);    // top edge of the bottom candle
    const minBody = unit * 10;
    const topBodyH = Math.min(topEdge, Math.max(minBody, Math.round(topEdge * (pipe.topBody || 0.6) * grow)));
    const botSpan = flyArea - bottomEdge;
    const botBodyH = Math.min(botSpan, Math.max(minBody, Math.round(botSpan * (pipe.bottomBody || 0.6) * grow)));
    return {
        unit, W,
        top: {
            body: { x: bodyX, y: topEdge - topBodyH, width: bodyW, height: topBodyH },
            wick: { x: wickX, y: 0, width: wickW, height: Math.max(0, topEdge - topBodyH) },
            edge: 'bottom', colors: CANDLE_COLORS.down, label: '-' + (pipe.topPct || '2.4') + '%'
        },
        bottom: {
            body: { x: bodyX, y: bottomEdge, width: bodyW, height: botBodyH },
            wick: { x: wickX, y: bottomEdge + botBodyH, width: wickW, height: Math.max(0, botSpan - botBodyH) },
            edge: 'top', colors: CANDLE_COLORS.up, label: '+' + (pipe.bottomPct || '3.1') + '%'
        }
    };
}
function candleRects(pipe) {
    const g = candleGeometry(pipe);
    return [g.top.body, g.top.wick, g.bottom.body, g.bottom.wick].filter(r => r.height > 0);
}
function drawCandle(c, part, unit) {
    const { body, wick, colors, edge, label } = part;
    const u = unit;
    // Wick: outlined thin bar running to the screen edge / ground
    if (wick.height > 0) {
        c.fillStyle = CANDLE_OUTLINE;
        c.fillRect(wick.x - u, wick.y, wick.width + u * 2, wick.height);
        c.fillStyle = colors.dark;
        c.fillRect(wick.x, wick.y, wick.width, wick.height);
        c.fillStyle = colors.base;
        c.fillRect(wick.x, wick.y, Math.max(u, wick.width / 2), wick.height);
    }
    if (body.height <= 0) return;
    const { x, y, width: w, height: h } = body;
    // Outline with clipped pixel corners
    c.fillStyle = CANDLE_OUTLINE;
    c.fillRect(x + u, y, w - u * 2, h);
    c.fillRect(x, y + u, w, h - u * 2);
    // Body fill + shading
    const ix = x + u, iy = y + u, iw = w - u * 2, ih = h - u * 2;
    if (iw <= 0 || ih <= 0) return;
    c.fillStyle = colors.base;
    c.fillRect(ix, iy, iw, ih);
    const hl = Math.max(u, Math.round(iw * 0.1 / u) * u);
    const sh = Math.max(u, Math.round(iw * 0.16 / u) * u);
    c.fillStyle = colors.light;
    c.fillRect(ix + u, iy + u, hl, ih - u * 2);
    c.fillStyle = colors.dark;
    c.fillRect(ix + iw - sh, iy, sh, ih);
    // Faint chart ticks for texture
    c.fillStyle = 'rgba(18, 14, 46, 0.1)';
    for (let ty = iy + u * 8; ty < iy + ih - u * 4; ty += u * 9) {
        c.fillRect(ix + hl + u * 2, ty, iw - hl - sh - u * 3, u);
    }
    // Glowing cap on the side facing the gap, gently pulsing
    const pulse = 0.55 + 0.25 * Math.sin(frames / 9 + x / 90);
    const capY = edge === 'bottom' ? y + h - u * 3 : y;
    c.save();
    c.shadowColor = colors.glow + pulse + ')';
    c.shadowBlur = u * 6;
    c.fillStyle = colors.light;
    c.fillRect(x + u, capY, w - u * 2, u * 3);
    c.restore();
    c.fillStyle = 'rgba(255,255,255,0.55)';
    c.fillRect(x + u * 2, edge === 'bottom' ? y + h - u * 2 : y + u, w - u * 4, u);
    // % change tag, tucked just inside the body near the gap
    if (h > u * 22 && w >= 64) {
        const fs = Math.max(8, Math.round(u * 2.5));
        c.font = `${fs}px 'Press Start 2P', monospace`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const ty = edge === 'bottom' ? y + h - u * 9 : y + u * 9;
        c.fillStyle = 'rgba(18, 14, 46, 0.55)';
        c.fillText(label, x + w / 2 + u / 2, ty + u / 2);
        c.fillStyle = '#FFFFFF';
        c.fillText(label, x + w / 2, ty);
    }
}
function drawPipesAsHTML() {
    const c = getCandleLayer();
    c.clearRect(0, 0, candleLayer.width / candleDpr, candleLayer.height / candleDpr);
    pipes.forEach(pipe => {
        if (pipe.x > canvas.width + 20 || pipe.x + (pipe.width || CONFIG.pipeWidth) < -20) return;
        const g = candleGeometry(pipe);
        drawCandle(c, g.top, g.unit);
        drawCandle(c, g.bottom, g.unit);
    });
}
function drawCoinsAsHTML() {
    const flyarea = document.getElementById('flyarea');
    while (htmlElements.coins.length > gameCoins.length) {
        const elem = htmlElements.coins.pop();
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    }
    gameCoins.forEach((coin, i) => {
        if (!htmlElements.coins[i]) {
            htmlElements.coins[i] = document.createElement('img');
            htmlElements.coins[i].src = 'assets/items/COIN.gif';
            htmlElements.coins[i].style.position = 'absolute';
            htmlElements.coins[i].style.pointerEvents = 'none';
            htmlElements.coins[i].style.zIndex = '30';
            htmlElements.coins[i].style.display = 'block';
            htmlElements.coins[i].style.visibility = 'visible';
            htmlElements.coins[i].style.opacity = '1';
            htmlElements.coins[i].setAttribute('data-coin', 'true');
            flyarea.appendChild(htmlElements.coins[i]);
        }
        const coinSize = coin.size || CONFIG.coinSize;
        htmlElements.coins[i].style.width = coinSize + 'px';
        htmlElements.coins[i].style.height = coinSize + 'px';
        htmlElements.coins[i].style.left = (coin.x - coinSize/2) + 'px';
        htmlElements.coins[i].style.top = (coin.y - coinSize/2) + 'px';
        htmlElements.coins[i].style.display = 'block';
    });
}
function drawEnemiesAsHTML() {
    const flyarea = document.getElementById('flyarea');
    while (htmlElements.enemies.length > enemies.length) {
        const elem = htmlElements.enemies.pop();
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    }
    enemies.forEach((enemy, i) => {
        if (!htmlElements.enemies[i]) {
            htmlElements.enemies[i] = document.createElement('img');
            htmlElements.enemies[i].style.position = 'absolute';
            htmlElements.enemies[i].style.pointerEvents = 'none';
            htmlElements.enemies[i].style.zIndex = '40';
            htmlElements.enemies[i].style.display = 'block';
            htmlElements.enemies[i].style.visibility = 'visible';
            htmlElements.enemies[i].style.opacity = '1';
            htmlElements.enemies[i].setAttribute('data-enemy', 'true');
            flyarea.appendChild(htmlElements.enemies[i]);
        }
        const currentCharIndex = htmlElements.enemies[i].getAttribute('data-char-index');
        if (currentCharIndex !== String(enemy.characterIndex)) {
            if (enemy.characterIndex !== undefined && bossOrder[enemy.characterIndex]) {
                const enemySrc = `assets/characters/enemies/${bossOrder[enemy.characterIndex]}?v=${Date.now()}`;
                htmlElements.enemies[i].src = enemySrc;
                htmlElements.enemies[i].setAttribute('data-char-index', enemy.characterIndex);
            }
        }
        const enemySize = enemy.size || CONFIG.enemySize;
        htmlElements.enemies[i].style.width = enemySize + 'px';
        htmlElements.enemies[i].style.height = enemySize + 'px';
        htmlElements.enemies[i].style.left = (enemy.x - enemySize/2) + 'px';
        htmlElements.enemies[i].style.top = (enemy.y - enemySize/2) + 'px';
        htmlElements.enemies[i].style.display = 'block';
    });
}
function drawBossAsHTML() {
    if (!boss) return;
    const flyarea = document.getElementById('flyarea');
    if (!htmlElements.boss) {
        htmlElements.boss = document.createElement('img');
        if (boss.characterIndex !== undefined && bossOrder[boss.characterIndex]) {
            htmlElements.boss.src = `assets/characters/enemies/${bossOrder[boss.characterIndex]}`;
        }
        htmlElements.boss.style.position = 'absolute';
        htmlElements.boss.style.pointerEvents = 'none';
        htmlElements.boss.style.zIndex = '45';
        htmlElements.boss.style.display = 'block';
        htmlElements.boss.style.filter = 'drop-shadow(0 0 20px red)';
        flyarea.appendChild(htmlElements.boss);
    }
    htmlElements.boss.style.width = boss.width + 'px';
    htmlElements.boss.style.height = boss.height + 'px';
    htmlElements.boss.style.left = (boss.x - boss.width/2) + 'px';
    htmlElements.boss.style.top = (boss.y - boss.height/2) + 'px';
}
function drawBossProjectiles() {
    if (!bossActive || !boss || !boss.projectiles || boss.projectiles.length === 0) return;
    ctx.save();
    for (const proj of boss.projectiles) {
        if (!proj) continue;
        ctx.fillStyle = '#ff0000';
        ctx.shadowColor = '#ff0000';
        ctx.shadowBlur = 15;
        ctx.beginPath();
        ctx.arc(proj.x, proj.y, proj.size / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffff00';
        ctx.shadowBlur = 5;
        ctx.beginPath();
        ctx.arc(proj.x, proj.y, proj.size / 4, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}
function drawBossHealthBar() {
    if (!boss) return;
    const barWidth = boss.width * 0.9; 
    const barHeight = 8;
    const barX = boss.x - barWidth / 2;
    const barY = boss.y - boss.height / 2 - 20; 
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillRect(barX, barY, barWidth, barHeight);
    const healthPercent = Math.max(0, bossHealth / bossMaxHealth);
    ctx.fillStyle = healthPercent > 0.5 ? '#00ff00' : healthPercent > 0.25 ? '#ffaa00' : '#ff0000';
    ctx.fillRect(barX, barY, barWidth * healthPercent, barHeight);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(barX, barY, barWidth, barHeight);
    ctx.fillStyle = '#ffffff';
    ctx.font = '11px Arial';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
    ctx.shadowBlur = 3;
    ctx.fillText(`${Math.ceil(bossHealth)}%`, boss.x, barY - 5);
    ctx.shadowBlur = 0;
}
function drawBird() {
    ctx.save();
    ctx.translate(bird.x, bird.y);
    ctx.rotate(bird.rotation * Math.PI / 180);
    if (imagesLoaded && images.bird.complete) {
        ctx.drawImage(images.bird, -bird.width/2, -bird.height/2, bird.width, bird.height);
    } else {
        ctx.fillStyle = '#FFD93D';
        ctx.beginPath();
        ctx.arc(0, 0, bird.width / 2, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}
function drawPipe(pipe) {
    if (imagesLoaded && images.pipeDown.complete && images.pipeUp.complete) {
        ctx.drawImage(images.pipeDown, pipe.x, 0, CONFIG.pipeWidth, pipe.topHeight);
        const pipeGap = pipe.gap || CONFIG.pipeGap; 
        const bottomPipeStart = pipe.topHeight + pipeGap;
        const bottomPipeHeight = flyArea - bottomPipeStart;
        ctx.drawImage(images.pipeUp, pipe.x, bottomPipeStart, CONFIG.pipeWidth, bottomPipeHeight);
    } else {
        const pipeGap = pipe.gap || CONFIG.pipeGap;
        ctx.fillStyle = '#5cb85c';
        ctx.fillRect(pipe.x, 0, CONFIG.pipeWidth, pipe.topHeight);
        ctx.fillRect(pipe.x, pipe.topHeight + pipeGap, CONFIG.pipeWidth, flyArea - pipe.topHeight - pipeGap);
    }
}
function drawCoin(coin) {
    ctx.save();
    ctx.translate(coin.x, coin.y);
    if (imagesLoaded && images.coin.complete) {
        ctx.drawImage(images.coin, -CONFIG.coinSize/2, -CONFIG.coinSize/2, CONFIG.coinSize, CONFIG.coinSize);
    } else {
    ctx.shadowColor = 'rgba(255, 215, 0, 0.8)';
    ctx.shadowBlur = 15;
    const gradient = ctx.createRadialGradient(0, 0, 5, 0, 0, CONFIG.coinSize / 2);
    gradient.addColorStop(0, '#FFD700');
    gradient.addColorStop(0.7, '#FFA500');
    gradient.addColorStop(1, '#FF8C00');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, CONFIG.coinSize / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#FF8C00';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, CONFIG.coinSize / 2 - 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#8B4513';
    ctx.font = 'bold 20px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 0);
    }
    ctx.restore();
}
function drawEnemy(enemy) {
    ctx.save();
    ctx.translate(enemy.x, enemy.y);
    if (images.enemies.length > 0 && enemy.characterIndex !== undefined) {
        const characterImg = images.enemies[enemy.characterIndex];
        if (characterImg && characterImg.complete) {
            ctx.drawImage(characterImg, -CONFIG.enemySize/2, -CONFIG.enemySize/2, CONFIG.enemySize, CONFIG.enemySize);
            ctx.restore();
            return;
        }
    }
    ctx.fillStyle = '#8B0000';
    ctx.beginPath();
    ctx.arc(0, 0, CONFIG.enemySize / 2, 0, Math.PI * 2);
    ctx.fill();
    const wingAngle = Math.sin(enemy.frame) * 0.5;
    ctx.fillStyle = '#A52A2A';
    ctx.beginPath();
    ctx.ellipse(-CONFIG.enemySize / 2, 0, 12, 8, -wingAngle, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(CONFIG.enemySize / 2, 0, 12, 8, wingAngle, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FF0000';
    ctx.beginPath();
    ctx.arc(-5, -3, 4, 0, Math.PI * 2);
    ctx.arc(5, -3, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'white';
    ctx.beginPath();
    ctx.moveTo(-3, 5);
    ctx.lineTo(-3, 10);
    ctx.lineTo(-1, 5);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(3, 5);
    ctx.lineTo(3, 10);
    ctx.lineTo(1, 5);
    ctx.fill();
    ctx.restore();
}
function spawnPipe(forceStatic = false, offsetDistance = 0) {
    const isMobile = window.innerWidth <= 600;
    const pipeWidth = isMobile ? CONFIG.pipeWidth * 0.75 : CONFIG.pipeWidth; 
    const coinSize = isMobile ? CONFIG.coinSize * 0.75 : CONFIG.coinSize; 
    const enemySize = isMobile ? CONFIG.enemySize * 0.75 : CONFIG.enemySize; 
    // Opening is sized to the rocket: roomy at the start, tightening slowly
    // with score, never below ~2x the rocket's height.
    const baseGap = Math.round(bird.height * 2.7);
    const minGap = Math.round(bird.height * 2.05);
    const gapReduction = Math.min(pace() * 0.6, baseGap - minGap);
    const currentGap = Math.max(baseGap - gapReduction, minGap);
    const margin = Math.max(60, flyArea * 0.08);
    const minHeight = margin;
    const maxHeight = Math.max(minHeight, flyArea - currentGap - margin);
    let topHeight = Math.random() * (maxHeight - minHeight) + minHeight;
    // Keep the next opening within reach of the previous one
    const maxShift = forceStatic ? flyArea * 0.22 : flyArea * 0.35;
    if (lastGapTop !== null) {
        topHeight = Math.min(Math.max(topHeight, lastGapTop - maxShift), lastGapTop + maxShift);
        topHeight = Math.min(Math.max(topHeight, minHeight), maxHeight);
    }
    lastGapTop = topHeight;
    const pipeGap = currentGap;
    const gapCenter = topHeight + pipeGap / 2;
    if (!forceStatic) {
        pipeSpawnCounter++;
    }
    const isStatic = forceStatic || (pipeSpawnCounter % 2 === 0); 
    const staticFrames = [7, 8, 9, 10, 11];
    const staticFrame = isStatic ? staticFrames[Math.floor(Math.random() * staticFrames.length)] : 0;
    pipes.push({
        x: canvas.width + offsetDistance, 
        topHeight: topHeight,
        passed: false,
        frame: staticFrame,
        gap: currentGap,
        width: pipeWidth, 
        isStatic: isStatic, 
        staticFrame: staticFrame,
        // Candle look: how much of each column is solid body vs thin wick,
        // and the % change printed on it. The gap-facing edge never moves.
        topBody: 0.45 + Math.random() * 0.4,
        bottomBody: 0.45 + Math.random() * 0.4,
        topPct: (Math.random() * 9 + 0.5).toFixed(1),
        bottomPct: (Math.random() * 9 + 0.5).toFixed(1)
    });
    if (itemDue && !forceStatic) {
        itemDue = false;
        powerUps.push({
            x: canvas.width + pipeWidth / 2 + offsetDistance,
            y: gapCenter,
            type: pickItemType(),
            size: isMobile ? 54 : 70,
            bob: Math.random() * 6
        });
    } else if (Math.random() > 0.05) {
        gameCoins.push({
            x: canvas.width + pipeWidth / 2 + offsetDistance,
            y: gapCenter + (Math.random() - 0.5) * 40,
            frame: 0,
            size: coinSize
        });
    }
}
function spawnCoin() {
}
function spawnCoinSafely() {
}
function spawnCoinInPipeGap() {
}
function spawnEnemy() {
}
function spawnEnemyInPipeGap() {
}
function spawnPowerUp() {
    const spawnNearTop = Math.random() > 0.5;
    const yPosition = spawnNearTop 
        ? Math.random() * 80 + 30  
        : flyArea - Math.random() * 80 - 30; 
    powerUps.push({
        x: canvas.width,
        y: yPosition,
        type: 'slowMotion',
        rotation: 0,
        size: 90
    });
}
function activateSlowMotion() {
    slowMotionActive = true;
    slowMotionEndTime = Date.now() + 3000;
    playSound('coin');
}
function updatePowerUps(speed) {
    for (let i = powerUps.length - 1; i >= 0; i--) {
        powerUps[i].x -= speed;
        if (powerUps[i].x + powerUps[i].size < 0) {
            powerUps.splice(i, 1);
            continue;
        }
        const dx = bird.x - powerUps[i].x;
        const dy = bird.y - powerUps[i].y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < (bird.width / 2 + powerUps[i].size / 2)) {
            activateItem(powerUps[i].type);
            powerUps.splice(i, 1);
        }
    }
    if (slowMotionActive && Date.now() >= slowMotionEndTime) {
        slowMotionActive = false;
    }
}
let powerUpElements = [];
function drawPowerUps() {
    return; // items are drawn on the fx layer (drawFx)
    const flyarea = document.getElementById('flyarea');
    while (powerUpElements.length > powerUps.length) {
        const elem = powerUpElements.pop();
        if (elem && elem.parentNode) elem.parentNode.removeChild(elem);
    }
    powerUps.forEach((powerUp, i) => {
        if (!powerUpElements[i]) {
            powerUpElements[i] = document.createElement('img');
            powerUpElements[i].src = 'assets/items/GOLD COIN.gif';
            powerUpElements[i].style.position = 'absolute';
            powerUpElements[i].style.pointerEvents = 'none';
            powerUpElements[i].style.zIndex = '30';
            powerUpElements[i].style.display = 'block';
            powerUpElements[i].style.filter = 'drop-shadow(0 0 10px gold)';
            flyarea.appendChild(powerUpElements[i]);
        }
        powerUpElements[i].style.width = powerUp.size + 'px';
        powerUpElements[i].style.height = powerUp.size + 'px';
        powerUpElements[i].style.left = (powerUp.x - powerUp.size/2) + 'px';
        powerUpElements[i].style.top = (powerUp.y - powerUp.size/2) + 'px';
        powerUpElements[i].style.display = 'block';
    });
}
function drawSlowMotionIndicator() {
    return; // shown in drawFx's effect timers
    if (!slowMotionActive) return;
    const timeLeft = Math.max(0, slowMotionEndTime - Date.now());
    const percent = timeLeft / 3000;
    const isMobile = window.innerWidth <= 600;
    const barWidth = 150;
    const barHeight = 6;
    const barX = (canvas.width - barWidth) / 2;
    const barY = isMobile ? canvas.height - 80 : canvas.height * 0.7; 
    ctx.fillStyle = '#ffffff';
    ctx.font = '12px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('SLOW MOTION', canvas.width / 2, barY - 8);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.fillRect(barX, barY, barWidth, barHeight);
    ctx.fillStyle = '#00d9ff';
    ctx.fillRect(barX, barY, barWidth * percent, barHeight);
}
function startBossFight() {
    bossActive = true;
    lastBossScore = pace();
    bossMaxHealth = 100; 
    bossHealth = bossMaxHealth;
    pipes = [];
    gameCoins = [];
    enemies = [];
    powerUps = [];
    slowMotionActive = false;
    turboFrames = 0;
    itemDue = false;
    const isMobile = window.innerWidth <= 600;
    const bossSize = 180; 
    const bossXPosition = isMobile ? 0.85 : 0.75; 
    boss = {
        x: canvas.width * bossXPosition,
        y: flyArea / 2,
        width: bossSize,
        height: bossSize,
        velocityY: 0,
        targetY: flyArea / 2,
        attackTimer: 0,
        attackPattern: 0, 
        frame: 0,
        characterIndex: currentBossIndex, 
        projectiles: []
    };
    currentBossIndex = (currentBossIndex + 1) % bossOrder.length;
}
function updateBoss(gameSpeed) {
    if (!boss) return;
    boss.targetY = flyArea * 0.3 + Math.sin(frames / 40) * (flyArea * 0.3);
    boss.velocityY += (boss.targetY - boss.y) * 0.03;
    boss.y += boss.velocityY;
    boss.velocityY *= 0.92;
    boss.frame = Math.floor((frames / 9) % 4);
    boss.attackTimer++;
    if (boss.attackTimer % 180 === 0) {
        boss.attackPattern = (boss.attackPattern + 1) % 4; 
    }
    const isMobile = window.innerWidth <= 600;
    const isMachineGun = boss.attackPattern === 3;
    const shootInterval = isMobile ? 
        (isMachineGun ? 40 : 60) : 
        30; 
    const maxProjectiles = isMachineGun ? 6 : 2;
    const canShoot = isMobile ? (boss.projectiles.length <= maxProjectiles) : true;
    if (boss.attackTimer % shootInterval === 0 && canShoot) {
        shootBossPattern(boss.attackPattern);
    }
    updateBossProjectiles();
    if (frames % 6 === 0) { 
        bossHealth -= 0.5; 
    }
    if (checkBossProjectileCollision() && !absorbHit()) {
        gameOver();
        return;
    }
    if (bossHealth <= 0) {
        endBossFight(true);
        return;
    }
}
function shootBossPattern(patternIndex) {
    if (!boss || !bossActive) return;
    const isMobile = window.innerWidth <= 600;
    const projectileScale = isMobile ? 0.8 : 1.0;
    const velocityMultiplier = gameSpeedMultiplier;
    const startX = boss.x - boss.width / 2;
    const startY = boss.y;
    switch(patternIndex) {
        case 0:
            if (isMobile) {
                const targetY = Math.random() * flyArea;
                const dy = targetY - startY;
                const dx = -canvas.width;
                const angle = Math.atan2(dy, dx);
                boss.projectiles.push({
                    x: startX,
                    y: startY,
                    vx: Math.cos(angle) * 5 * velocityMultiplier, 
                    vy: Math.sin(angle) * 5 * velocityMultiplier,
                    size: 30 * projectileScale
                });
            } else {
                boss.projectiles.push({
                    x: startX,
                    y: startY,
                    vx: -6 * velocityMultiplier,
                    vy: 0,
                    size: 30 * projectileScale
                });
            }
            break;
        case 1:
            const angleRange = isMobile ? 50 : 30; 
            const angleStep = isMobile ? 25 : 30; 
            const spreadSpeed = isMobile ? 4.5 : 5; 
            for (let angle = -angleRange; angle <= angleRange; angle += angleStep) {
                const rad = (angle * Math.PI) / 180;
                boss.projectiles.push({
                    x: startX,
                    y: startY,
                    vx: Math.cos(rad + Math.PI) * spreadSpeed * velocityMultiplier,
                    vy: Math.sin(rad + Math.PI) * spreadSpeed * velocityMultiplier,
                    size: 25 * projectileScale
                });
            }
            break;
        case 2:
            const bulletCount = isMobile ? 6 : 5; 
            const spiralSpeed = isMobile ? 3.5 : 4; 
            for (let i = 0; i < bulletCount; i++) {
                const angle = (i * (360 / bulletCount)) + (frames * 2);
                const rad = (angle * Math.PI) / 180;
                boss.projectiles.push({
                    x: startX,
                    y: startY,
                    vx: Math.cos(rad) * spiralSpeed * velocityMultiplier,
                    vy: Math.sin(rad) * spiralSpeed * velocityMultiplier,
                    size: 20 * projectileScale
                });
            }
            break;
        case 3:
            if (isMobile) {
                const targetY = bird.y;
                const dy = targetY - startY;
                const dx = -canvas.width;
                const angle = Math.atan2(dy, dx);
                for (let i = 0; i < 3; i++) {
                    const spreadAngle = (i - 1) * 0.15; 
                    boss.projectiles.push({
                        x: startX,
                        y: startY,
                        vx: Math.cos(angle + spreadAngle) * 5.5 * velocityMultiplier,
                        vy: Math.sin(angle + spreadAngle) * 5.5 * velocityMultiplier,
                        size: 22 * projectileScale
                    });
                }
            } else {
                boss.projectiles.push({
                    x: startX,
                    y: startY,
                    vx: -7 * velocityMultiplier,
                    vy: 0,
                    size: 25 * projectileScale
                });
            }
            break;
    }
    if (soundEnabled && sounds.bossShoot) {
        try {
            sounds.bossShoot.currentTime = 0;
            sounds.bossShoot.play().catch(err => {});
        } catch (e) {}
    }
}
function updateBossProjectiles() {
    if (!boss) return;
    for (let i = boss.projectiles.length - 1; i >= 0; i--) {
        const proj = boss.projectiles[i];
        proj.x += proj.vx;
        proj.y += proj.vy;
        if (proj.x < -50 || proj.x > canvas.width + 50 || 
            proj.y < -50 || proj.y > flyArea + 50) {
            boss.projectiles.splice(i, 1);
        }
    }
}
function checkBossProjectileCollision() {
    if (!boss) return false;
    const birdLeft = bird.x - bird.width / 2 + 10; 
    const birdRight = bird.x + bird.width / 2 - 10;
    const birdTop = bird.y - bird.height / 2 + 10;
    const birdBottom = bird.y + bird.height / 2 - 10;
    for (const proj of boss.projectiles) {
        const projLeft = proj.x - proj.size / 2;
        const projRight = proj.x + proj.size / 2;
        const projTop = proj.y - proj.size / 2;
        const projBottom = proj.y + proj.size / 2;
        if (!(birdRight < projLeft || birdLeft > projRight || 
              birdBottom < projTop || birdTop > projBottom)) {
            if (soundEnabled && sounds.die) {
                try {
                    sounds.die.currentTime = 0;
                    sounds.die.play().catch(err => {});
                } catch (e) {}
            }
            return true; 
        }
    }
    return false;
}
function endBossFight(victory) {
    if (!bossActive) return; 
    bossActive = false;
    if (boss) {
        boss.projectiles = [];
    }
    boss = null;
    if (htmlElements.boss && htmlElements.boss.parentNode) {
        htmlElements.boss.parentNode.removeChild(htmlElements.boss);
        htmlElements.boss = null;
    }
    if (victory) {
        if (soundEnabled && sounds.bossDefeat) {
            try {
                sounds.bossDefeat.currentTime = 0;
                sounds.bossDefeat.play().catch(err => {});
            } catch (e) {}
        }
        lastBossScore = pace();
        const bossReward = 10;
        coins += bossReward;
        score += bossReward; 
        updateBigScore();
        updateHUD();
        playSound('coin');
        showScorePopup('+10', boss.x, boss.y);
    }
}
function checkPipeCollision(pipe) {
    const birdPos = {
        x: bird.x - bird.width / 2,
        y: bird.y - bird.height / 2,
        width: bird.width,
        height: bird.height
    };
    // Shave a few pixels off each candle so grazing an edge doesn't count
    const give = 4;
    const rects = candleRects(pipe).map(r => ({ x: r.x + give, y: r.y + give,
        width: Math.max(0, r.width - give * 2), height: Math.max(0, r.height - give * 2) }));
    const cs = window.collisionSystem;
    for (const rect of rects) {
        if (masksPrecomputed && cs && cs.checkMaskVsRect) {
            if (cs.checkMaskVsRect('bird', bird.frame || 0, birdPos, rect, bird.rotation || 0)) return true;
        } else {
            // No pixel mask yet: use a forgiving box around the sprite
            const inset = { x: birdPos.x + birdPos.width * 0.2, y: birdPos.y + birdPos.height * 0.25,
                            width: birdPos.width * 0.6, height: birdPos.height * 0.5 };
            if (cs ? cs.checkAABB(inset, rect) : (inset.x < rect.x + rect.width && inset.x + inset.width > rect.x &&
                inset.y < rect.y + rect.height && inset.y + inset.height > rect.y)) return true;
        }
    }
    return false;
}
function checkCoinCollision(coin) {
    if (pixelPerfectCollision && masksPrecomputed && window.collisionSystem) {
        const coinFrame = coin.frame || 0;
        const birdFrame = bird.frame || 0;
        const birdPos = {
            x: bird.x - bird.width / 2,
            y: bird.y - bird.height / 2,
            width: bird.width,
            height: bird.height
        };
        const coinPos = {
            x: coin.x - CONFIG.coinSize / 2,
            y: coin.y - CONFIG.coinSize / 2,
            width: CONFIG.coinSize,
            height: CONFIG.coinSize
        };
        return window.collisionSystem.checkPixelCollision(
            'bird', birdFrame, birdPos,
            'coin', coinFrame, coinPos
        );
    } else {
        const dx = bird.x - coin.x;
        const dy = bird.y - coin.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        return distance < bird.height / 2 + CONFIG.coinSize / 2;
    }
}
function checkEnemyCollision(enemy) {
    if (pixelPerfectCollision && masksPrecomputed && window.collisionSystem) {
        const enemyFrame = Math.floor(enemy.frame) || 0;
        const birdFrame = bird.frame || 0;
        const enemyId = `enemy_${enemy.characterIndex}`;
        const birdPos = {
            x: bird.x - bird.width / 2,
            y: bird.y - bird.height / 2,
            width: bird.width,
            height: bird.height
        };
        const enemyPos = {
            x: enemy.x - CONFIG.enemySize / 2,
            y: enemy.y - CONFIG.enemySize / 2,
            width: CONFIG.enemySize,
            height: CONFIG.enemySize
        };
        return window.collisionSystem.checkPixelCollision(
            'bird', birdFrame, birdPos,
            enemyId, enemyFrame, enemyPos
        );
    } else {
        const dx = bird.x - enemy.x;
        const dy = bird.y - enemy.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        return distance < bird.height / 2 + CONFIG.enemySize / 2;
    }
}
function updateDistanceMeter() {
    let el = document.getElementById('distancemeter');
    if (!el) {
        el = document.createElement('div');
        el.id = 'distancemeter';
        document.getElementById('flyarea').appendChild(el);
    }
    const show = gameState === 'playing' || gameState === 'paused';
    el.style.display = show ? 'block' : 'none';
    if (show) el.textContent = Math.floor(distanceM) + ' M';
}
function showPassPopup(text = '+1', color) {
    const el = document.createElement('div');
    el.className = 'pass-popup';
    el.textContent = text;
    if (color) el.style.color = color;
    el.style.left = (bird.x + bird.width * 0.2) + 'px';
    el.style.top = (bird.y - bird.height * 0.7) + 'px';
    document.getElementById('flyarea').appendChild(el);
    setTimeout(() => el.remove(), 700);
}
function updateBigScore() {
    if (score === lastDisplayedScore) return;
    lastDisplayedScore = score;
    const bigscoreEl = document.getElementById('bigscore');
    bigscoreEl.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'row';
    wrapper.style.alignItems = 'center';
    wrapper.style.justifyContent = 'center';
    wrapper.style.flexWrap = 'nowrap';
    wrapper.style.gap = '2px';
    const digits = score.toString().split('');
    digits.forEach(digit => {
        const img = document.createElement('img');
        img.src = `assets/fonts/big/${digit}.png`;
        img.style.display = 'block';
        img.style.height = 'auto';
        img.style.width = 'auto';
        img.style.maxHeight = '60px';
        img.style.flexShrink = '0';
        img.style.imageRendering = 'pixelated';
        wrapper.appendChild(img);
    });
    bigscoreEl.appendChild(wrapper);
}
function updateHUD() {
}
function setSmallScore(elementId, value) {
    const element = document.getElementById(elementId);
    element.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'row';
    wrapper.style.alignItems = 'center';
    wrapper.style.justifyContent = 'center';
    wrapper.style.flexWrap = 'nowrap';
    const digits = value.toString().split('');
    digits.forEach(digit => {
        const img = document.createElement('img');
        img.src = `assets/fonts/small/${digit}.png`;
        wrapper.appendChild(img);
    });
    element.appendChild(wrapper);
}
function setMedal() {
    const medalEl = document.getElementById('medal');
    medalEl.innerHTML = '';
    if (score < 50) {
        medalEl.style.opacity = '0';
        return;
    }
    let medalType = 'bronze';
    if (score >= 300) medalType = 'platinum';
    else if (score >= 200) medalType = 'gold';
    else if (score >= 100) medalType = 'silver';
    const img = document.createElement('img');
    img.src = `assets/medals/${medalType}.png`;
    medalEl.appendChild(img);
    medalEl.style.opacity = '1';
}
async function gameOver() {
    gameState = 'gameOver';
    isPaused = false;
    document.getElementById('gameControls').style.display = 'none';
    document.getElementById('pauseOverlay').style.display = 'none';
    if (bossActive) {
        endBossFight(false); 
    }
    if (sounds.soundtrack) {
        sounds.soundtrack.pause();
        sounds.soundtrack.currentTime = 0;
    }
    playSound('die');
    performDeathAnimation();
    document.querySelectorAll('.animated').forEach(el => {
        el.classList.add('paused');
    });
    if (score > highscore) {
        highscore = score;
        saveHighScore();
    }
    // Leaderboard calls run in the background so the game-over panel
    // shows right away, even on a slow connection.
    const finalScore = score;
    (async () => {
        const qualifiesForTop10 = await isTop10Score(finalScore);
        const savedName = getSavedPlayerName();
        if (gameState !== 'gameOver' || score !== finalScore) return;
        if (qualifiesForTop10 && !savedName) {
            showNameInputModal();
        } else if (savedName) {
            await saveScore(savedName);
            displayLeaderboard();
        }
    })();
    document.getElementById('bigscore').style.display = 'none';
    const meter = document.getElementById('distancemeter');
    if (meter) meter.style.display = 'none';
    setTimeout(async () => {
        const scoreboard = document.getElementById('scoreboard');
        scoreboard.style.display = 'block';
        scoreboard.style.opacity = '1';
        const replayBtn = document.getElementById('replay');
        replayBtn.style.display = 'flex';
        replayBtn.style.opacity = '1';
        const shareBtn = document.getElementById('sharebutton');
        shareBtn.style.display = 'flex';
        shareBtn.style.opacity = '1';
        const buyBtn = document.getElementById('buylongbutton');
        buyBtn.style.display = 'flex';
        buyBtn.style.opacity = '1';
        document.getElementById('leaderboard-container').style.display = 'block';
        setSmallScore('currentscore', score);
        setSmallScore('highscore', highscore);
        const breakdown = document.getElementById('scorebreakdown');
        if (breakdown) {
            breakdown.innerHTML = `<span><b>${Math.floor(distanceM)}</b>M <b>+${distancePoints}</b></span><span>·</span>` +
                `<span>BONUS <b>+${score - distancePoints}</b></span>`;
        }
        setMedal();
        playSound('swoosh');
        displayLeaderboard();
    }, 500);
}
function getSavedPlayerName() {
    return localStorage.getItem('golongPlayerName');
}
function savePlayerName(name) {
    localStorage.setItem('golongPlayerName', name);
}
async function isTop10Score(playerScore) {
    if (!supabaseClient || playerScore <= 0) return false; 
    try {
        const { data, error } = await supabaseClient
            .from('leaderboard')
            .select('score')
            .order('score', { ascending: false })
            .limit(10);
        if (error) throw error;
        if (!data || data.length < 10) return true;
        const tenthScore = data[9].score;
        return playerScore > tenthScore;
    } catch (error) {
        console.error('Error checking top 10:', error);
        return false; 
    }
}
async function saveScore(playerName) {
    if (!supabaseClient || !playerName) return;
    try {
        const { data: existingData, error: fetchError } = await supabaseClient
            .from('leaderboard')
            .select('*')
            .eq('player_name', playerName)
            .maybeSingle();
        if (fetchError) {
            console.error('Error fetching existing data:', fetchError);
            return;
        }
        if (existingData) {
            if (score > existingData.score) {
                const { error: updateError } = await supabaseClient
                    .from('leaderboard')
                    .update({ score: score })
                    .eq('player_name', playerName);
                if (updateError) {
                    console.error('Error updating score:', updateError);
                }
            }
        } else {
            const { error: insertError } = await supabaseClient
                .from('leaderboard')
                .insert([{ player_name: playerName, score: score }]);
            if (insertError) {
                console.error('Error inserting score:', insertError);
            }
        }
    } catch (error) {
        console.error('Error saving score:', error);
    }
}
async function getLeaderboard() {
    if (!supabaseClient) {
        const data = localStorage.getItem('flappyBirdLeaderboard');
        return data ? JSON.parse(data) : [];
    }
    try {
        const { data, error } = await supabaseClient
            .from('leaderboard')
            .select('*')
            .order('score', { ascending: false })
            .limit(10);
        if (error) throw error;
        return data || [];
    } catch (error) {
        console.error('Error fetching leaderboard:', error);
        return [];
    }
}
async function displayLeaderboard() {
    const leaderboard = await getLeaderboard();
    const tbody = document.getElementById('leaderboardBody');
    tbody.innerHTML = '';
    if (leaderboard.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4">No scores yet!</td></tr>';
        return;
    }
    const trophyImages = {
        1: 'assets/medals/trophies/top1.png',
        2: 'assets/medals/trophies/top2.png',
        3: 'assets/medals/trophies/top3.png'
    };
    leaderboard.forEach((entry, index) => {
        const row = document.createElement('tr');
        const rank = index + 1;
        if (rank <= 3) {
            row.className = `trophy-rank${rank}`;
        }
        let trophyCell = '<td class="trophy-col">';
        if (rank <= 3) {
            trophyCell += `<img src="${trophyImages[rank]}" class="trophy-icon" alt="${rank}">`;
        } else {
            trophyCell += '';
        }
        trophyCell += '</td>';
        row.innerHTML = `
            ${trophyCell}
            <td>${rank}</td>
            <td>${entry.player_name || 'Anonymous'}</td>
            <td>${entry.score}</td>
        `;
        tbody.appendChild(row);
    });
}
async function displayStartLeaderboard() {
    const leaderboard = await getLeaderboard();
    const tbody = document.getElementById('startLeaderboardBody');
    tbody.innerHTML = '';
    if (leaderboard.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4">No scores yet!</td></tr>';
        return;
    }
    const trophyImages = {
        1: 'assets/medals/trophies/top1.png',
        2: 'assets/medals/trophies/top2.png',
        3: 'assets/medals/trophies/top3.png'
    };
    leaderboard.forEach((entry, index) => {
        const row = document.createElement('tr');
        const rank = index + 1;
        if (rank <= 3) {
            row.className = `trophy-rank${rank}`;
        }
        let trophyCell = '<td class="trophy-col">';
        if (rank <= 3) {
            trophyCell += `<img src="${trophyImages[rank]}" class="trophy-icon" alt="${rank}">`;
        } else {
            trophyCell += '';
        }
        trophyCell += '</td>';
        row.innerHTML = `
            ${trophyCell}
            <td>${rank}</td>
            <td>${entry.player_name || 'Anonymous'}</td>
            <td>${entry.score}</td>
        `;
        tbody.appendChild(row);
    });
}
function shareScore() {
    const text = `I just scored ${score} points on GO $LONG by @long! Play now and see if you can beat my score! Play here: https://longonsol.com/game`;
    const twitterUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`;
    window.open(twitterUrl, '_blank', 'width=550,height=420');
}
function buyLong() {
    window.open('https://pump.fun/coin/31a7WPnRKh64kVZbb2RVetY1uE1EjRE7bitoF2cxpump', '_blank');
}
function showScorePopup(text, x, y) {
    const popup = document.createElement('div');
    popup.textContent = text;
    popup.style.position = 'absolute';
    popup.style.left = x + 'px';
    popup.style.top = y + 'px';
    popup.style.fontSize = '48px';
    popup.style.fontFamily = "'Press Start 2P', monospace";
    popup.style.color = '#FFD700';
    popup.style.fontWeight = 'bold';
    popup.style.textShadow = '4px 4px 0 rgba(0, 0, 0, 0.8), 0 0 20px rgba(255, 215, 0, 0.8)';
    popup.style.zIndex = '9999';
    popup.style.pointerEvents = 'none';
    popup.style.animation = 'scorePopup 2s ease-out forwards';
    const flyarea = document.getElementById('flyarea');
    flyarea.appendChild(popup);
    setTimeout(() => {
        if (popup.parentNode) {
            popup.parentNode.removeChild(popup);
        }
    }, 2000);
}
function performDeathAnimation() {
    const birdElement = htmlElements.bird;
    if (!birdElement) return;
    const isMobile = window.innerWidth <= 600;
    if (isMobile) {
        birdElement.style.opacity = '0';
        return;
    }
    let flashCount = 0;
    const maxFlashes = 6;
    const flashInterval = setInterval(() => {
        flashCount++;
        if (flashCount % 2 === 0) {
            birdElement.style.opacity = '0';
        } else {
            birdElement.style.opacity = '1';
        }
        if (flashCount >= maxFlashes) {
            clearInterval(flashInterval);
            birdElement.style.opacity = '0'; 
        }
    }, 100); 
}
function showNameInputModal() {
    const modal = document.getElementById('nameInputModal');
    const input = document.getElementById('playerNameInput');
    modal.style.display = 'flex';
    input.value = '';
}
function hideNameInputModal() {
    const modal = document.getElementById('nameInputModal');
    modal.style.display = 'none';
}
let submittingName = false;
async function handleNameSubmit() {
    // touchend and click both fire on phones; only submit once
    if (submittingName) return;
    const input = document.getElementById('playerNameInput');
    const playerName = input.value.trim();
    if (!playerName) {
        alert('Please enter a name!');
        return;
    }
    submittingName = true;
    try {
        savePlayerName(playerName);
        hideNameInputModal();
        await saveScore(playerName);
        await displayLeaderboard();
    } finally {
        submittingName = false;
    }
}
function playSound(type) {
    if (!soundEnabled) return;
    try {
        switch(type) {
            case 'jump':
                sounds.jump.currentTime = 0;
                sounds.jump.play().catch(e => {});
                break;
            case 'score':
                sounds.score.currentTime = 0;
                sounds.score.play().catch(e => {});
                break;
            case 'coin':
                const coinSound = sounds.score.cloneNode();
                coinSound.volume = 0.2;
                coinSound.playbackRate = 1.5;
                coinSound.play().catch(e => {});
                break;
            case 'hit':
                sounds.hit.currentTime = 0;
                sounds.hit.play().catch(e => {});
                break;
            case 'die':
                sounds.die.currentTime = 0;
                sounds.die.play().catch(e => {});
                break;
            case 'swoosh':
                sounds.swoosh.currentTime = 0;
                sounds.swoosh.play().catch(e => {});
                break;
        }
    } catch(e) {}
}
function togglePause() {
    if (gameState !== 'playing') return;
    isPaused = !isPaused;
    const pauseOverlay = document.getElementById('pauseOverlay');
    if (isPaused) {
        pauseOverlay.style.display = 'flex';
        document.querySelectorAll('.animated').forEach(el => {
            el.classList.add('paused');
        });
        if (sounds.soundtrack) {
            sounds.soundtrack.pause();
        }
    } else {
        pauseOverlay.style.display = 'none';
        document.querySelectorAll('.animated').forEach(el => {
            el.classList.remove('paused');
        });
        if (musicEnabled && sounds.soundtrack) {
            sounds.soundtrack.play().catch(e => {});
        }
    }
}
function toggleMusic() {
    musicEnabled = !musicEnabled;
    const musicBtn = document.getElementById('musicToggle');
    const musicText = musicBtn ? musicBtn.querySelector('.music-text') : null;
    const scoreboardMusicBtn = document.getElementById('scoreboardMusicToggle');
    const scoreboardMusicText = scoreboardMusicBtn ? scoreboardMusicBtn.querySelector('.music-icon') : null;
    if (musicEnabled) {
        if (musicText) {
            musicText.textContent = 'ON';
            musicText.style.color = '#46DDB1';
            musicBtn.classList.remove('off');
        }
        if (scoreboardMusicText) {
            scoreboardMusicText.textContent = 'MUSIC ON';
            scoreboardMusicText.style.color = '#46DDB1';
            scoreboardMusicBtn.classList.remove('off');
        }
        if (gameState === 'playing' && !isPaused && sounds.soundtrack) {
            sounds.soundtrack.play().catch(e => {});
        }
    } else {
        if (musicText) {
            musicText.textContent = 'OFF';
            musicText.style.color = '#999';
            musicBtn.classList.add('off');
        }
        if (scoreboardMusicText) {
            scoreboardMusicText.textContent = 'MUSIC OFF';
            scoreboardMusicText.style.color = '#999';
            scoreboardMusicBtn.classList.add('off');
        }
        if (sounds.soundtrack) {
            sounds.soundtrack.pause();
        }
    }
}
function toggleSound() {
    soundEnabled = !soundEnabled;
    const soundBtn = document.getElementById('soundToggle');
    const soundText = soundBtn ? soundBtn.querySelector('.sound-text') : null;
    const scoreboardSfxBtn = document.getElementById('scoreboardSfxToggle');
    const scoreboardSfxText = scoreboardSfxBtn ? scoreboardSfxBtn.querySelector('.music-icon') : null;
    if (soundEnabled) {
        if (soundText) {
            soundText.textContent = 'ON';
            soundText.style.color = '#46DDB1';
            soundBtn.classList.remove('off');
        }
        if (scoreboardSfxText) {
            scoreboardSfxText.textContent = 'SFX ON';
            scoreboardSfxText.style.color = '#46DDB1';
            scoreboardSfxBtn.classList.remove('off');
        }
    } else {
        if (soundText) {
            soundText.textContent = 'OFF';
            soundText.style.color = '#999';
            soundBtn.classList.add('off');
        }
        if (scoreboardSfxText) {
            scoreboardSfxText.textContent = 'SFX OFF';
            scoreboardSfxText.style.color = '#999';
            scoreboardSfxBtn.classList.add('off');
        }
    }
}
