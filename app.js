'use strict';

const STORE_KEY = 'note-state';
const FIRST = 21; // A0
const LAST = 108; // C8
const WHITES = 52;
const MIN_VIEW = 7; // white keys visible at full zoom (one octave)
const MAX_KEY_RATIO = 10; // a white key is never taller than this many times its width
const portrait = window.matchMedia('(orientation: portrait)'); // the CSS rotates the app

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const keyboard = $('keys');
const map = $('map');
const settings = $('settings');

// The visible range, in white-key units from A0. 23 is middle C.
let view = { start: 23, count: 10 };
let sound = 'piano';

/* ---------- Keys ---------- */

const isBlack = (midi) => [1, 3, 6, 8, 10].includes(midi % 12);
const pct = (n) => `${(n / WHITES) * 100}%`;

function buildKeys(container) {
  const byNote = new Map();
  let whites = 0;
  for (let midi = FIRST; midi <= LAST; midi++) {
    const key = document.createElement('div');
    const black = isBlack(midi);
    key.className = `key ${black ? 'black' : 'white'}`;
    key.dataset.midi = midi;
    key.style.left = pct(black ? whites - 0.3 : whites);
    key.style.width = pct(black ? 0.6 : 1);
    if (!black) {
      whites++;
      if (midi % 12 === 0) {
        const label = document.createElement('span');
        label.textContent = `C${midi / 12 - 1}`;
        key.append(label);
      }
    }
    container.append(key);
    byNote.set(midi, key);
  }
  return byNote;
}

const keys = buildKeys(keyboard);
buildKeys($('map-keys'));

/* ---------- View ---------- */

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

function setView(start, count) {
  view.count = clamp(count, MIN_VIEW, WHITES);
  view.start = clamp(start, 0, WHITES - view.count);
  keyboard.style.width = `${(WHITES / view.count) * 100}%`;
  keyboard.style.left = `${(-view.start / view.count) * 100}%`;
  // Zoomed out, the keyboard shrinks and centres between black bars.
  keyboard.style.maxHeight = `${(stage.clientWidth / view.count) * MAX_KEY_RATIO}px`;
  $('window').style.left = pct(view.start);
  $('window').style.width = pct(view.count);
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ view, sound }));
  } catch (error) {
    console.warn('Could not save settings', error);
  }
}

/* ---------- Scroll and zoom bar ---------- */

let drag = null;

const mapUnits = (event) => {
  const box = map.getBoundingClientRect();
  // When rotated, the bar runs down the screen.
  const along = portrait.matches ? (event.clientY - box.top) / box.height : (event.clientX - box.left) / box.width;
  return along * WHITES;
};

map.addEventListener('pointerdown', (event) => {
  if (drag) return;
  try { map.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
  const at = mapUnits(event);
  const edge = event.target.dataset.edge;
  // A tap outside the window jumps there, then carries on as a scroll.
  if (!edge && (at < view.start || at > view.start + view.count)) setView(at - view.count / 2, view.count);
  drag = { id: event.pointerId, edge, at, start: view.start, end: view.start + view.count };
});

map.addEventListener('pointermove', (event) => {
  if (!drag || event.pointerId !== drag.id) return;
  const moved = mapUnits(event) - drag.at;
  if (drag.edge === 'left') {
    const start = clamp(drag.start + moved, 0, drag.end - MIN_VIEW);
    setView(start, drag.end - start);
  } else if (drag.edge === 'right') {
    const end = clamp(drag.end + moved, drag.start + MIN_VIEW, WHITES);
    setView(drag.start, end - drag.start);
  } else {
    setView(drag.start + moved, view.count);
  }
});

function endDrag(event) {
  if (!drag || event.pointerId !== drag.id) return;
  drag = null;
  save();
}
map.addEventListener('pointerup', endDrag);
map.addEventListener('pointercancel', endDrag);

/* ---------- Sound. Everything is synthesised, so it works offline. ---------- */

let audio = null;
let output = null;

function startAudio() {
  if (!audio) {
    audio = new (window.AudioContext || window.webkitAudioContext)();
    const limiter = audio.createDynamicsCompressor();
    limiter.connect(audio.destination);
    output = audio.createGain();
    output.gain.value = 0.5;
    output.connect(limiter);
  }
  if (audio.state !== 'running') audio.resume();
}

function oscillator(type, frequency, destination, detune = 0) {
  const osc = audio.createOscillator();
  osc.type = type;
  osc.frequency.value = frequency;
  osc.detune.value = detune;
  osc.connect(destination);
  osc.start();
  return osc;
}

// Starts a note and returns a function that releases it.
function playNote(midi) {
  const now = audio.currentTime;
  const frequency = 440 * 2 ** ((midi - 69) / 12);
  const amp = audio.createGain();
  amp.gain.setValueAtTime(0, now);
  amp.connect(output);
  const sources = [];
  let release = 0.15;

  if (sound === 'piano') {
    // Harmonics that are slightly stretched and die away faster the higher they are.
    const ring = clamp(4 - (midi - 36) / 18, 0.8, 5);
    [1, 0.5, 0.28, 0.17, 0.1, 0.06].forEach((level, i) => {
      const n = i + 1;
      const partial = frequency * n * Math.sqrt(1 + 0.0004 * n * n);
      if (partial > 12000) return;
      const gain = audio.createGain();
      gain.gain.setValueAtTime(level, now);
      gain.gain.setTargetAtTime(0, now + 0.01, ring / (2.5 * (1 + i * 0.6)));
      gain.connect(amp);
      sources.push(oscillator('sine', partial, gain));
    });
    amp.gain.linearRampToValueAtTime(0.4, now + 0.005);
  } else {
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.connect(amp);
    if (sound === 'lead') {
      filter.Q.value = 6;
      filter.frequency.setValueAtTime(Math.min(frequency * 10, 14000), now);
      filter.frequency.setTargetAtTime(Math.min(frequency * 3, 8000), now, 0.15);
      sources.push(oscillator('sawtooth', frequency, filter), oscillator('square', frequency, filter, 8));
      amp.gain.linearRampToValueAtTime(0.16, now + 0.01);
      release = 0.2;
    } else {
      filter.frequency.value = Math.min(frequency * 4, 6000);
      sources.push(oscillator('sawtooth', frequency, filter, -9), oscillator('sawtooth', frequency, filter, 9),
        oscillator('triangle', frequency / 2, filter));
      amp.gain.linearRampToValueAtTime(0.16, now + 0.35);
      release = 0.9;
    }
  }

  return () => {
    const at = audio.currentTime;
    // Hold the current level before fading, to avoid a click during the attack.
    if (amp.gain.cancelAndHoldAtTime) amp.gain.cancelAndHoldAtTime(at);
    else amp.gain.cancelScheduledValues(at);
    amp.gain.setTargetAtTime(0, at, release / 4);
    sources.forEach((osc) => osc.stop(at + release * 2));
    sources[0].addEventListener('ended', () => amp.disconnect());
  };
}

/* ---------- Playing: one note per finger, sliding between keys ---------- */

const fingers = new Map(); // pointerId -> { midi, stop }

function noteUnder(event) {
  const key = document.elementFromPoint(event.clientX, event.clientY)?.closest('#keys .key');
  return key ? Number(key.dataset.midi) : null;
}

function press(id, midi) {
  const current = fingers.get(id);
  if (current.midi === midi) return;
  release(current);
  current.midi = midi;
  if (midi === null) return;
  current.stop = playNote(midi);
  keys.get(midi).classList.add('down');
}

function release(finger) {
  if (finger.midi === null) return;
  finger.stop();
  const { midi } = finger;
  finger.midi = null;
  // Keep the key lit while another finger is still on it.
  if (![...fingers.values()].some((other) => other.midi === midi)) keys.get(midi).classList.remove('down');
}

function lift(id) {
  const finger = fingers.get(id);
  if (!finger) return;
  release(finger);
  fingers.delete(id);
}

const liftAll = () => [...fingers.keys()].forEach(lift);

stage.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  startAudio();
  try { stage.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
  fingers.set(event.pointerId, { midi: null, stop: null });
  press(event.pointerId, noteUnder(event));
});
stage.addEventListener('pointermove', (event) => {
  if (fingers.has(event.pointerId)) press(event.pointerId, noteUnder(event));
});
stage.addEventListener('pointerup', (event) => lift(event.pointerId));
stage.addEventListener('pointercancel', (event) => lift(event.pointerId));
// iOS only unlocks audio at the end of a touch.
window.addEventListener('touchend', () => { if (audio) startAudio(); });
window.addEventListener('contextmenu', (event) => event.preventDefault());
window.addEventListener('blur', liftAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) liftAll(); });

/* ---------- Settings and QR code ---------- */

function showSound() {
  document.querySelectorAll('[data-sound]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.sound === sound));
}

document.querySelectorAll('[data-sound]').forEach((button) => button.addEventListener('click', () => {
  sound = button.dataset.sound;
  showSound();
  save();
}));

function showSettings() {
  liftAll();
  // A file:// address is no use to another device, so fall back to the published one.
  const url = location.protocol === 'file:' ? 'https://colinlove.github.io/note/' : location.href.split(/[?#]/)[0];
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  $('qr-code').innerHTML = code.createSvgTag({ scalable: true, margin: 0 });
  $('qr-url').textContent = url;
  settings.showModal();
}

$('open-settings').addEventListener('click', showSettings);
settings.addEventListener('click', (event) => { if (event.target === settings) settings.close(); });

/* ---------- Start ---------- */

try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY));
  if (Number.isFinite(saved?.view?.start) && Number.isFinite(saved?.view?.count)) view = saved.view;
  if (['piano', 'lead', 'pad'].includes(saved?.sound)) sound = saved.sound;
} catch (error) {
  console.warn('Could not load settings', error);
}
setView(view.start, view.count);
window.addEventListener('resize', () => {
  liftAll();
  setView(view.start, view.count);
});
showSound();
