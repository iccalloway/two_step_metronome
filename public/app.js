// ---------- Metronome (Web Audio, look-ahead scheduling) ----------
const PATTERN = [
  { kind: 'quick', beats: 1 },
  { kind: 'quick', beats: 1 },
  { kind: 'slow',  beats: 2 },
  { kind: 'slow',  beats: 2 },
];
const LOOKAHEAD_MS = 25, SCHEDULE_AHEAD = 0.12;

let ctx = null, master = null;
let bpm = 180, playing = false;
let stepIdx = 0, nextTime = 0;
const visualQueue = [];

const $ = id => document.getElementById(id);
const stepEls = [...document.querySelectorAll('.step')];

function ensureAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.connect(ctx.destination);
    applyVolumes();
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function playSound(kind, t) {
  // Quick: short bright tick. Slow: lower, rounder thump.
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  const quick = kind === 'quick';
  osc.type = quick ? 'square' : 'triangle';
  osc.frequency.setValueAtTime(quick ? 1400 : 520, t);
  if (!quick) osc.frequency.exponentialRampToValueAtTime(260, t + 0.15);
  const dur = quick ? 0.04 : 0.18;
  const peak = quick ? 0.35 : 0.9;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function advance() {
  nextTime += PATTERN[stepIdx].beats * (60 / bpm);
  stepIdx = (stepIdx + 1) % PATTERN.length;
}

function scheduler() {
  // If the timer was delayed (throttled tab, busy page), skip clicks whose time
  // has passed instead of playing them all at once. The beat grid is unchanged.
  while (nextTime < ctx.currentTime) advance();
  while (nextTime < ctx.currentTime + SCHEDULE_AHEAD) {
    playSound(PATTERN[stepIdx].kind, nextTime);
    visualQueue.push({ i: stepIdx, t: nextTime });
    advance();
  }
  if (locked) trackVideo();
}

// The look-ahead tick runs in a Web Worker: browsers throttle timers in
// background tabs far less inside workers than on the page itself.
const tickWorker = new Worker(URL.createObjectURL(new Blob([`
  let id = null;
  onmessage = e => {
    clearInterval(id);
    if (e.data === 'start') id = setInterval(() => postMessage('tick'), ${LOOKAHEAD_MS});
  };
`], { type: 'text/javascript' })));
tickWorker.onmessage = () => { if (playing) scheduler(); };

function draw() {
  if (!playing) return;
  let current = null;
  while (visualQueue.length && visualQueue[0].t <= ctx.currentTime) current = visualQueue.shift();
  if (current) stepEls.forEach((el, i) => el.classList.toggle('on', i === current.i));
  requestAnimationFrame(draw);
}

function begin(i, t) {
  playing = true;
  stepIdx = i;
  nextTime = t;
  visualQueue.length = 0;
  scheduler();
  tickWorker.postMessage('start');
  requestAnimationFrame(draw);
  $('playBtn').textContent = '❚❚ Pause';
}

// Manual start. While the video is playing, this also sets where the pattern
// starts: press Play on the beat you want QUICK 1 to land on.
function start() {
  ensureAudio();
  if (playing) return;
  if (videoPlaying()) return startLocked(true);
  locked = false;
  begin(0, ctx.currentTime + 0.06);
}

function stop() {
  playing = false;
  locked = false;
  tickWorker.postMessage('stop');
  stepEls.forEach(el => el.classList.remove('on'));
  $('playBtn').textContent = '▶ Play';
}

// ---------- Slider (shared by tempo and video delay) ----------
// o: min, max, minor/major tick spacing, tickLabel(v), fillFrom (value the fill
// grows from), get() / set(v) for the value, keyStep / pageStep for the keyboard.
function makeSlider(el, o) {
  const pct = v => (v - o.min) / (o.max - o.min) * 100;
  const ticks = el.querySelector('.ticks');
  for (let v = o.min; v <= o.max; v += o.minor) {
    const major = (v - o.min) % o.major === 0;
    ticks.insertAdjacentHTML('beforeend',
      `<div class="tick${major ? ' major' : ''}" style="left:${pct(v)}%"></div>` +
      (major ? `<div class="tick-label" style="left:${pct(v)}%">${o.tickLabel(v)}</div>` : ''));
  }
  const fromPointer = e => {
    const r = el.getBoundingClientRect();
    return o.min + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (o.max - o.min);
  };
  el.addEventListener('pointerdown', e => {
    el.setPointerCapture(e.pointerId);
    el.focus();
    o.set(fromPointer(e));
  });
  el.addEventListener('pointermove', e => {
    if (el.hasPointerCapture(e.pointerId)) o.set(fromPointer(e));
  });
  el.addEventListener('keydown', e => {
    const k = o.keyStep, pg = o.pageStep;
    const step = { ArrowRight: k, ArrowUp: k, ArrowLeft: -k, ArrowDown: -k, PageUp: pg, PageDown: -pg }[e.key];
    if (step) { e.preventDefault(); e.stopPropagation(); o.set(o.get() + step); }
    else if (e.key === 'Home') { e.preventDefault(); o.set(o.min); }
    else if (e.key === 'End') { e.preventDefault(); o.set(o.max); }
  });
  const num = el.querySelector('.bubble span');
  return {
    // Move the handle to `v` and show `text` in the bubble.
    render(v, text) {
      const from = pct(o.fillFrom ?? o.min), at = pct(v);
      el.style.setProperty('--pct', at + '%');
      el.style.setProperty('--fill-left', Math.min(from, at) + '%');
      el.style.setProperty('--fill-width', Math.abs(at - from) + '%');
      el.setAttribute('aria-valuenow', text);
      num.textContent = text;
    },
  };
}

// ---------- Tempo ----------
// `bpm` is the internal quick rate that drives the timing. The display shows
// half of it (the song's tempo, one beat per slow), so keep `bpm` even and
// step it by 2 to move the display by 1.
const MIN_BPM = 60, MAX_BPM = 360;
function shown(v) { return v / 2; }
const bpmSlider = makeSlider($('bpmSlider'), {
  min: MIN_BPM, max: MAX_BPM, minor: 10, major: 60, tickLabel: shown,
  get: () => bpm, set: v => setBpm(v), keyStep: 2, pageStep: 20,
});
function setBpm(v) {
  bpm = Math.max(MIN_BPM, Math.min(MAX_BPM, 2 * Math.round(v / 2)));
  bpmSlider.render(bpm, shown(bpm));
}
setBpm(bpm);

$('playBtn').onclick = () => playing ? stop() : start();
$('minus').onclick = () => setBpm(bpm - 2);
$('plus').onclick = () => setBpm(bpm + 2);
// Master volume scales both the clicks and the video.
function applyVolumes() {
  const g = $('masterVol').value / 100;
  if (master) master.gain.value = $('vol').value / 100 * g;
  if (player && player.setVolume) player.setVolume(Math.round($('ytVol').value * g));
}
$('vol').oninput = applyVolumes;
$('masterVol').oninput = applyVolumes;

// Tap tempo: average the intervals of the last few taps.
let taps = [];
function tap() {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  if (taps.length > 8) taps.shift();
  if (taps.length >= 2) {
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    // Taps mark the slows; a slow is 2 beats, so BPM is twice the tap rate.
    setBpm(2 * 60000 / avg);
  }
}
$('tap').onclick = tap;

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'text') return;
  if (e.code === 'Space') { e.preventDefault(); playing ? stop() : start(); }
  else if (e.code === 'ArrowUp') { e.preventDefault(); setBpm(bpm + 2); }
  else if (e.code === 'ArrowDown') { e.preventDefault(); setBpm(bpm - 2); }
  else if (e.key === 't' || e.key === 'T') tap();
  else if (e.key === '[') setDelay(delayMs - 10);
  else if (e.key === ']') setDelay(delayMs + 10);
});

// ---------- Video delay ----------
// Positive values play the clicks later, to match a video whose sound lags.
// Changing it shifts the running beat grid without changing tempo.
let delayMs = 0;
function setDelay(ms) {
  ms = Math.max(-500, Math.min(500, Math.round(ms / 10) * 10));
  if (playing) nextTime += (ms - delayMs) / 1000;
  delayMs = ms;
  delaySlider.render(ms, (ms > 0 ? '+' : '') + ms);
}
const delaySlider = makeSlider($('delaySlider'), {
  min: -500, max: 500, minor: 50, major: 250, fillFrom: 0,
  tickLabel: v => (v > 0 ? '+' : '') + v,
  get: () => delayMs, set: v => setDelay(v), keyStep: 10, pageStep: 50,
});
setDelay(0);
$('delayMinus').onclick = () => setDelay(delayMs - 10);
$('delayPlus').onclick = () => setDelay(delayMs + 10);
$('delayReset').onclick = () => setDelay(0);

// ---------- YouTube ----------
let player = null, ytReady = false, pendingId = null;

window.onYouTubeIframeAPIReady = () => {
  ytReady = true;
  if (pendingId) createPlayer(pendingId);
};
(function loadYtApi() {
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(s);
})();

function parseYouTubeId(input) {
  input = input.trim();
  if (/^[\w-]{11}$/.test(input)) return input;
  try {
    const u = new URL(input);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1, 12);
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/\/(embed|shorts|live)\/([\w-]{11})/);
    if (m) return m[2];
  } catch {}
  return null;
}

function createPlayer(id) {
  $('playerWrap').style.display = 'block';
  document.body.classList.add('has-video');
  anchorVT = null; // new song: the pattern starts wherever it first plays
  if (player) { player.cueVideoById(id); return; }
  player = new YT.Player('player', {
    videoId: id,
    playerVars: { playsinline: 1, rel: 0 },
    events: {
      onReady: applyVolumes,
      onStateChange: onVideoState,
      onError: e => msg(`YouTube couldn't play this video (error ${e.data}). Some videos block embedding; try another upload.`, true),
    },
  });
}

function msg(text, isErr) {
  $('ytMsg').textContent = text;
  $('ytMsg').classList.toggle('err', !!isErr);
}

$('loadYt').onclick = () => {
  const id = parseYouTubeId($('ytUrl').value);
  if (!id) return msg("That doesn't look like a YouTube link.", true);
  ensureAudio(); // create audio during this click so the video can start the clicks later
  msg('Clicks start and stop with the video.');
  if (ytReady) createPlayer(id); else pendingId = id;
};
$('ytUrl').addEventListener('keydown', e => { if (e.key === 'Enter') $('loadYt').click(); });
$('ytVol').oninput = applyVolumes;

function videoPlaying() {
  return player && player.getPlayerState && player.getPlayerState() === YT.PlayerState.PLAYING;
}
// ---------- Lock clicks to the video ----------
// While the video plays, the click grid is tied to the song's position, so
// pausing, resuming or seeking picks the pattern up where the song is.
const STEP_START = [0, 1, 2, 4]; // beat where each step begins in the 6-beat pattern
const PATTERN_BEATS = 6;
let locked = false;   // clicks are following the video
let anchorVT = null;  // a video time (s) where the pattern starts (QUICK 1)
let videoOffset = 0;  // video time ≈ ctx.currentTime + videoOffset while playing
let offsetSamples = [], lockedAt = 0;

const beatSec = () => 60 / bpm;
// The song time a click at audio time `a` marks, after the video delay.
const toVideo = a => a - delayMs / 1000 + videoOffset;
const readOffset = () => player.getCurrentTime() - ctx.currentTime;

function startLocked(newAnchor) {
  ensureAudio();
  videoOffset = readOffset();
  offsetSamples = [videoOffset];
  lockedAt = ctx.currentTime;
  const lead = ctx.currentTime + 0.06;
  const v = toVideo(lead);
  if (newAnchor || anchorVT === null) anchorVT = v;
  // Where in the 6-beat pattern the song is at `lead`, then the next step from there.
  const pos = (((v - anchorVT) / beatSec()) % PATTERN_BEATS + PATTERN_BEATS) % PATTERN_BEATS;
  let i = STEP_START.findIndex(b => b >= pos - 1e-6);
  const target = i === -1 ? PATTERN_BEATS : STEP_START[i];
  if (i === -1) i = 0;
  begin(i, lead + (target - pos) * beatSec());
  locked = true;
}

// Runs on every scheduler tick while locked.
function trackVideo() {
  // YouTube's reported time is a little jittery, so for the first 2 s after
  // locking, take the median of many readings and shift the grid to match.
  if (ctx.currentTime - lockedAt < 2) {
    offsetSamples.push(readOffset());
    const sorted = [...offsetSamples].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    nextTime -= median - videoOffset; // video further ahead than thought -> clicks earlier
    videoOffset = median;
  }
  // Remember where the running grid sits in the song (follows BPM and delay changes).
  anchorVT = toVideo(nextTime) - STEP_START[stepIdx] * beatSec();
}

function onVideoState(e) {
  const S = YT.PlayerState;
  if (e.data === S.PLAYING) {
    if (playing) stop();
    startLocked(false);
  } else if ((e.data === S.PAUSED || e.data === S.BUFFERING || e.data === S.ENDED) && locked) {
    stop();
  }
}
