import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { compilePlay, ballAir, OFF, DEF, BASKET, dist2 } from './engine.js';
import { buildCourt, SCENE_THEMES } from './court.js';
import { createPlayer, posePlayer, handPoint, createBall, createHalo, BALL_R, LABEL_SIZE, LABEL_Y } from './players.js';
import { Notation } from './notation.js';
import { CameraRig } from './camera.js';
import { PLAYS, SECTIONS } from './plays/index.js';
import { t as tr, applyStatic, localize, initLang, setLang, getLang, labelsFor } from './i18n.js';
import { scoreBugView } from './clock.js';
import { createLibrary, categoryTerms } from './library.js';
import { readIds, variant, branchTime, readMeta } from './reads.js';
import { createReadsUI } from './reads-ui.js';
import { keyBelongsToTarget, roveIndex } from './shortcuts.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const viewport = $('#viewport');
const isSmall = Math.min(screen.width, screen.height) < 700;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ── 렌더러 / 장면 ─────────────────────────────────────────────
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  // WebGL을 못 쓰는 브라우저(그래픽 가속이 꺼졌거나 차단된 기기, 오래된 WebView): 다시 시도로는 안 되므로 그 이유를 보여 준다
  $('#loading').dataset.reason = 'nogl';
  document.documentElement.classList.add('app-failed');
  throw err;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
viewport.prepend(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');   // 이름은 작전이 바뀔 때 renderInfo가 붙인다

const scene = new THREE.Scene();
scene.background = new THREE.Color(SCENE_THEMES.dark.bg);   // 실제 색은 applyTheme()에서 맞춘다
scene.fog = new THREE.Fog(SCENE_THEMES.dark.bg, 120, 260);
const pmrem = new THREE.PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
pmrem.dispose();
room.dispose?.();

const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 700);

scene.add(new THREE.HemisphereLight(0xe8eefc, 0x2b1d10, 0.5));
const key = new THREE.DirectionalLight(0xfff3e6, 1.6);
key.position.set(18, 62, 40);
key.target.position.set(0, 0, 20);
key.castShadow = true;
key.shadow.mapSize.set(isSmall ? 1024 : 2048, isSmall ? 1024 : 2048);
Object.assign(key.shadow.camera, { left: -38, right: 38, top: 38, bottom: -38, near: 10, far: 160 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.03;
scene.add(key, key.target);
// 엔드라인 쪽에서 비추는 보조광: 이 빛이 약하면 엔드라인 카메라에서 유니폼이 갈색·남색으로 어두워져 번호 색과 달라 보인다
const fill = new THREE.DirectionalLight(0xfff3e6, 1.1);
fill.position.set(-14, 34, -30);
scene.add(fill);

// 선수 번호 라벨이 웹폰트를 쓰므로 선수는 폰트가 준비된 뒤 init()에서 만든다
const players = {};
const ball = createBall(), halo = createHalo();
scene.add(ball, halo);
const notation = new Notation(scene);
const rig = new CameraRig(camera, renderer.domElement);
let court = null;

// ── 상태 & 저장된 설정 ─────────────────────────────────────────
const PREF_KEY = 'hoops-playbook:prefs';
const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; } })();

const state = {
  idx: 0, cp: null, t: 0, playing: false,
  speed: [0.5, 0.75, 1, 1.5].includes(prefs.speed) ? prefs.speed : 1,
  loop: !!prefs.loop,
  showDef: prefs.showDef ?? true,
  showLabels: prefs.showLabels ?? true,
  readMode: ['auto', 'relaxed', 'step', 'off'].includes(prefs.readMode) ? prefs.readMode : 'auto',
  hold: null,       // { k, remaining, total } — 단계 시작 전 '읽는 시간'
  waiting: false,   // 단계별 모드에서 다음 단계 시작을 기다리는 중
  scrubbing: false, stepShown: -1,
  read: null,         // 지금 보고 있는 수비 대응(읽기) id. 분기가 없는 작전이면 null
  readChosen: false,  // 이 작전에서 읽기를 직접 골랐는지 (탭, 분기점 선택지, 링크, '보기' 버튼)
  prompt: null,       // 분기점 선택지: { wait: true } (단계별 모드) 또는 { remaining, total } (자동 진행)
};
notation.visible = prefs.showNotes ?? true;
initLang(prefs.lang);
let langPref = prefs.lang;   // ?lang=로 연 언어는 저장하지 않는다. KO/EN을 직접 누를 때만 바뀐다
const curPlay = () => PLAYS[state.idx];
const content = () => localize(state.cp.play);   // 선택한 읽기의 단계까지 붙은 작전
const meta = () => readMeta(curPlay(), getLang());

// 작전 × 읽기마다 한 번만 컴파일한다
const cpCache = new Map();
function compiled(play, readId) {
  const key = `${play.id}:${readId ?? ''}`;
  if (!cpCache.has(key)) cpCache.set(key, compilePlay(variant(play, readId)));
  return cpCache.get(key);
}
const collapsedSections = new Set(Array.isArray(prefs.collapsed) ? prefs.collapsed : []);

function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      speed: state.speed, loop: state.loop, showDef: state.showDef, showLabels: state.showLabels,
      showNotes: notation.visible, readMode: state.readMode, lang: langPref || undefined, theme: themePref || undefined,
      collapsed: [...collapsedSections],
    }));
  } catch { /* 저장소를 못 쓰는 환경이면 무시 */ }
}

// ── 테마 (다크 / 라이트) ─────────────────────────────────────
// 직접 고른 적이 없으면 시스템 설정을 따른다. 첫 화면 색은 index.html의 인라인 스크립트가 먼저 맞춰 둔다.
const systemLight = window.matchMedia('(prefers-color-scheme: light)');
let themePref = ['light', 'dark'].includes(prefs.theme) ? prefs.theme : null;
const currentTheme = () => themePref ?? (systemLight.matches ? 'light' : 'dark');
const PAGE_BG = { dark: '#141311', light: '#f1f0ee' };

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  $('meta[name="theme-color"]').setAttribute('content', PAGE_BG[theme]);
  scene.background.set(SCENE_THEMES[theme].bg);
  scene.fog.color.set(SCENE_THEMES[theme].bg);
  court?.setTheme(theme);
  syncThemeBtn();
}

function syncThemeBtn() {
  const light = currentTheme() === 'light';
  const b = $('#btn-theme');
  b.querySelector('use').setAttribute('href', light ? '#i-moon' : '#i-sun');
  const label = tr(light ? 'theme.toDark' : 'theme.toLight');
  b.setAttribute('aria-label', label);
  b.title = label;
}

function toggleTheme() {
  themePref = currentTheme() === 'light' ? 'dark' : 'light';
  applyTheme();
  savePrefs();
}
systemLight.addEventListener('change', () => { if (!themePref) applyTheme(); });

// ── 읽기 모드 ─────────────────────────────────────────────────
// 1배속은 실제 경기 속도로 두고, 단계가 시작될 때 설명을 읽을 시간을 따로 준다.
// 그동안 코트에는 이번 단계의 동선(전술판 표기)과 관련 선수 강조가 먼저 나타난다.
const READ_FACTOR = { auto: 1, relaxed: 1.7 };
// 한국어는 글자 수(초당 약 12자), 영어는 단어 수(초당 약 4.5단어)로 읽는 시간을 잡는다
function readTime(text) {
  const plain = text.replace(/\*\*|\[x?\d\]/g, '');
  const sec = getLang() === 'en'
    ? 1 + plain.split(/\s+/).filter(Boolean).length / 4.5
    : 1 + plain.replace(/\s+/g, '').length / 12;
  return clamp(sec, 2.5, 10);
}

function beginStep(k) {
  state.hold = null;
  state.waiting = false;
  if (state.readMode === 'off') return;
  if (state.readMode === 'step') {
    state.playing = false;
    state.waiting = true;
    syncPlayBtn();
    return;
  }
  const total = readTime(content().steps[k].text) * READ_FACTOR[state.readMode];
  state.hold = { k, remaining: total, total };
}

function skipWait() {
  if (state.prompt) { pickRead(state.read); return; }
  if (atEnd()) { restart(); return; }
  if (state.hold) state.hold = null;
  else if (state.waiting) { state.waiting = false; state.playing = true; state.userPaused = false; syncPlayBtn(); }
}

// ── 텍스트 포맷: [1] → 공격 칩, [x1] → 수비 칩, **굵게** ─────────
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function fmt(s) {
  return esc(s)
    // 선수 칩과 바로 붙은 조사('[x5]는', "[5]'s")가 줄 끝에서 갈라지지 않게 묶는다
    .replace(/(\[x?\d\])([^\s[*<]{1,4})(?=[\s*<]|$)/g, '<span class="nb">$1$2</span>')
    .replace(/\[x(\d)\]/g, '<span class="pc d">X$1</span>')
    .replace(/\[(\d)\]/g, '<span class="pc o">$1</span>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

// ── 수비 대응별 분기 (js/reads.js, js/reads-ui.js) ───────────
const readsUI = createReadsUI({
  tabs: $('#read-tabs'), prompt: $('#branch-prompt'), tr, fmt,
  onTab: (id) => (state.prompt ? pickRead(id) : selectRead(id)),
  onPick: (id) => pickRead(id),
});

// 읽기 바꾸기. 분기점 전이면 위치를 그대로 두고(공유 구간은 같으므로 끊김이 없다), 지났으면 분기점으로 돌아간다.
function selectRead(id) {
  const play = curPlay();
  const ids = readIds(play);
  if (!ids.length) return;
  if (!ids.includes(id)) id = ids[0];
  // 끝까지 본 뒤 다른 읽기를 고르면 비교하려는 것이므로 분기점부터 바로 재생한다 (중간에 직접 멈춘 경우는 멈춘 채로 둔다)
  const ended = atEnd();
  closePrompt();
  state.read = id;
  state.readChosen = true;
  const bt = branchTime(play);
  const atBranch = state.t >= bt;
  if (ended && atBranch) { state.playing = true; state.userPaused = false; showCourt(); }
  if (atBranch) { state.t = bt; state.hold = null; state.waiting = false; }
  state.cp = compiled(play, id);
  notation.build(state.cp);
  renderInfo();
  prevT = state.t;
  syncReadParam();
  if (atBranch) beginStep(play.reads.at);
  syncPlayBtn();
}

// 작전이 끝까지 재생되어 마지막 장면에 멈춰 있는지
const atEnd = () => !state.playing && !state.prompt && !state.scrubbing && !!state.cp && state.t >= state.cp.end - 0.01;

const shouldPrompt = () => !!curPlay().reads && !state.readChosen && state.readMode !== 'off';

// 분기점 선택지: 단계별 모드는 고를 때까지 기다리고, 자동 모드는 읽는 시간이 지나면 지금 탭으로 계속한다
function openPrompt() {
  const m = meta();
  state.hold = null;
  state.waiting = false;
  readsUI.showPrompt(m, state.read, !!state.cp.zone);
  $('#caption').classList.add('has-prompt');
  $('#stage').classList.add('prompt-open');
  if (state.readMode === 'step') {
    state.prompt = { wait: true };
    state.playing = false;
    // 단계별 모드에서는 선택지가 기다리므로 지금 읽기 버튼으로 포커스를 옮긴다(스크린 리더가 질문을 읽도록).
    // 검색창 같은 입력란에 타이핑 중이면 포커스를 빼앗지 않는다
    if (!document.activeElement?.closest('input, textarea, select')) focusPrompt();
  } else {
    // 질문과 선택지를 모두 읽을 시간(최소 6초). 선택지 위에 마우스나 포커스가 있으면 카운트다운을 멈춘다
    const words = [m.prompt, ...m.reads.map((r) => r.label)].join(' ');
    const total = Math.max(6, readTime(words)) * READ_FACTOR[state.readMode];
    const bp = $('#branch-prompt');
    state.prompt = { remaining: total, total, held: bp.matches(':hover') || bp.contains(document.activeElement) };
  }
  revealPrompt();
  syncPlayBtn();
}

// 마지막 입력이 터치·마우스인지 키보드인지. focusFromPointer: 지금 포커스가 마우스나 터치로 눌러서 간 것인지
let touchInput = false, pointerInput = false, focusFromPointer = false;
window.addEventListener('pointerdown', (e) => { pointerInput = true; touchInput = e.pointerType === 'touch'; }, true);
window.addEventListener('keydown', () => { pointerInput = touchInput = false; }, true);
document.addEventListener('focusin', () => { focusFromPointer = pointerInput; });

const scrollMode = () => (reducedMotion.matches ? 'auto' : 'smooth');

// 화면이 낮은 휴대폰에서 선택지가 아래로 잘려 있으면 보일 만큼만 스크롤한다. 코트 위쪽이 화면 밖으로 밀려나지는 않게 한다
function revealPrompt() {
  const p = $('#branch-prompt').getBoundingClientRect(), v = $('.view').getBoundingClientRect();
  const by = Math.min(p.bottom + 12 - innerHeight, v.top - 4);
  if (p.top > 0 && by > 0) window.scrollBy({ top: by, behavior: scrollMode() });
}

// 휴대폰·태블릿: 아래쪽 설명에서 재생을 시작하면 코트가 보이게 올라간다
function showCourt() {
  if (!mobileMQ.matches) return;
  const v = $('.view').getBoundingClientRect();
  // 코트 바로 위의 제목 줄을 기준으로 삼는다: 가로로 든 휴대폰에서는 .view가 화면에 붙어 있어(sticky) 제자리를 알 수 없다
  if (v.top < 0 || v.bottom > innerHeight) window.scrollBy({ top: $('header.toolbar').getBoundingClientRect().bottom, behavior: scrollMode() });
}

// 지금 읽기 버튼으로 포커스. 터치로 조작 중이면 옮기지 않는다 (질문은 캡션의 aria-live가 읽는다)
function focusPrompt() {
  if (touchInput) return;
  $('#branch-prompt .bp-options button.current')?.focus({ preventScroll: true });
  revealPrompt();
}

function closePrompt() {
  if (!state.prompt) return;
  const hadFocus = $('#branch-prompt').contains(document.activeElement);
  state.prompt = null;
  readsUI.hidePrompt();
  $('#caption').classList.remove('has-prompt');
  $('#stage').classList.remove('prompt-open');
  // 키보드로 골랐을 때만 재생 버튼으로 옮긴다. 마우스로 고른 뒤 Enter(바로 재생)나 Space가 엉뚱하게 재생 버튼을 누르지 않게
  if (hadFocus && !focusFromPointer) $('#btn-play').focus({ preventScroll: true });
}

// auto: 자동 모드의 시간 초과나 읽기 모드 끄기로 넘어간 경우. 직접 고른 게 아니므로 다시 보면 또 묻는다.
function pickRead(id, auto = false) {
  selectRead(id);
  if (auto) state.readChosen = false;
  state.playing = true;
  state.userPaused = false;
  beginStep(curPlay().reads.at);
  syncPlayBtn();
}

// 주소의 검색 매개변수 하나를 바꾸거나(null이면) 지운다
function setParam(key, value) {
  const params = new URLSearchParams(location.search);
  if (value == null) params.delete(key); else params.set(key, value);
  const q = params.toString();
  history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
}

// ?read=switch 처럼 주소에 남긴다 (기본 읽기면 지운다)
function syncReadParam() {
  const params = new URLSearchParams(location.search);
  const base = readIds(curPlay())[0];
  if (state.read && state.read !== base) params.set('read', state.read);
  else params.delete('read');
  const q = params.toString();
  history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
}

// 대응 수비 목록의 '보기': 그 읽기로 바꾸고 분기 직전 단계부터 재생
function watchRead(id) {
  selectRead(id);
  seekStep(curPlay().reads.at - 1, true);
  // 대응 수비 목록이 다시 그려졌으므로 같은 '보기' 버튼에 포커스를 돌려준다
  $(`#info-counters .watch[data-read="${id}"]`)?.focus({ preventScroll: mobileMQ.matches });
  showCourt();
}

// ── 작전 목록 (js/library.js) ────────────────────────────────
const library = createLibrary({
  plays: PLAYS, sections: SECTIONS, tr, localize, catTerms: categoryTerms(SECTIONS, labelsFor),
  onSelect: (i) => { selectPlay(i, true, { push: true }); if (sheet.open) sheet.close(); },
  collapsed: collapsedSections,
  onCollapse: () => savePrefs(),
});

// 데스크톱은 사이드바에, 좁은 화면(<1280px)은 제목을 누르면 열리는 아래쪽 시트에 같은 목록을 둔다
const mobileMQ = window.matchMedia('(max-width: 1279px)');
const sheet = $('#library-sheet');
function mountLibrary() {
  if (mobileMQ.matches) $('#library-sheet .sheet-body').append(library.el);
  else {
    if (sheet.open) sheet.close();
    $('#sidebar .brand').after(library.el);
  }
}
function openLibrary() {
  if (!mobileMQ.matches) { library.focusSearch(); return; }
  sheet.showModal();
  // 목록만 스크롤한다. scrollIntoView는 시트 자체까지 밀어 올려 손잡이와 닫기 버튼을 가린다
  const item = $('#library-sheet .play-item.active');
  const list = item?.closest('.lib-list');
  if (item && list) list.scrollTop += item.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - item.offsetHeight) / 2;
}

// ── 작전 설명 패널 ───────────────────────────────────────────
function renderInfo() {
  const p = state.cp.play;
  const c = content();
  $('#hud-cat').textContent = tr('hud.meta', { cat: tr(`cat.${p.category}`), level: tr(`level.${p.difficulty}`) });
  // 존 수비 작전: 범례에 '존', 대응 목록 제목은 '공격은 어떻게 깨나'
  $('[data-zone-only]').hidden = !state.cp.zone;
  $('[data-handoff-only]').hidden = !state.cp.notes.flat().some((n) => n.kind === 'handoff');
  const hc = $('#h-counters');
  hc.dataset.i18n = state.cp.zone ? 'h.beats' : 'h.counters';
  hc.textContent = tr(hc.dataset.i18n);
  const tabsKey = state.cp.zone ? 'branch.tabs.zone' : 'branch.tabs';
  const rl = $('.read-bar-label');
  rl.dataset.i18n = tabsKey;
  rl.textContent = tr(tabsKey);
  $('#read-tabs').dataset.i18nAria = tabsKey;
  $('#read-tabs').setAttribute('aria-label', tr(tabsKey));
  $('#hud-title').textContent = c.name;
  $('#info-summary').innerHTML = fmt(c.summary);
  $('#info-when').innerHTML = fmt(c.when);
  // 대표 사례가 없는 콘텐츠(스토어 빌드)에서는 섹션을 숨긴다
  $('#info-famous').closest('.block').hidden = !c.famous;
  $('#info-famous').innerHTML = c.famous ? fmt(c.famous) : '';
  $('#info-keys').innerHTML = c.keys.map((k) => `<li>${fmt(k)}</li>`).join('');
  // 애니메이션으로 볼 수 있는 대응 수비에는 '보기' 버튼 (read id는 한국어 본문의 counters에 있다)
  const m = meta();
  const ids = readIds(curPlay());
  $('#info-counters').innerHTML = c.counters.map((x, i) => {
    const rid = curPlay().counters[i]?.read;
    const watch = rid && ids.includes(rid)
      ? `<button type="button" class="watch" data-read="${rid}" aria-label="${esc(tr('branch.watch.aria', { label: x.name }))}"><svg aria-hidden="true"><use href="#i-play" /></svg>${esc(tr('branch.watch'))}</button>` : '';
    return `<div><dt><span>${esc(x.name)}</span>${watch}</dt><dd>${fmt(x.desc)}</dd></div>`;
  }).join('');
  $$('#info-counters .watch').forEach((b) => b.addEventListener('click', () => watchRead(b.dataset.read)));
  readsUI.render(m, state.read);
  const ol = $('#info-steps');
  ol.innerHTML = '';
  c.steps.forEach((st, k) => {
    if (m && k === m.at) {
      const div = document.createElement('li');
      div.className = 'branch-divider';
      div.setAttribute('aria-hidden', 'true');
      div.textContent = tr(state.cp.zone ? 'branch.divider.zone' : 'branch.divider', { label: m.reads.find((r) => r.id === state.read).label });
      ol.append(div);
    }
    const li = document.createElement('li');
    li.innerHTML = `<button><span class="n">${k + 1}</span><span class="st">${esc(st.title)}</span><span class="now">${tr('step.now')}</span></button>`;
    li.querySelector('button').addEventListener('click', () => { seekStep(k, true); showCourt(); });
    ol.append(li);
  });
  buildTimeline();
  $('#time-total').textContent = state.cp.end.toFixed(1);
  library.setActive(PLAYS[state.idx].id);
  document.title = `${c.name} · 3D Hoops Playbook`;
  renderer.domElement.setAttribute('aria-label', tr('aria.court', { name: c.name }));
  state.stepShown = -1;
  fitCaption();
}

// 데스크톱: 캡션 높이를 이 작전에서 가장 긴 단계(읽는 시간 표시, 분기 직후 한 줄, 분기 선택지 포함)에 맞춰 둔다.
// 단계마다 캡션 높이가 바뀌면 코트가 커졌다 작아졌다 하므로, 재생 중에는 코트 크기가 그대로 있게 한다
const desktopMQ = window.matchMedia('(min-width: 1280px)');
function fitCaption() {
  const cap = $('#caption');
  cap.style.minHeight = '';
  if (!desktopMQ.matches || !state.cp || !cap.offsetWidth) return;
  const probe = cap.cloneNode(true);
  probe.removeAttribute('aria-live');
  probe.setAttribute('aria-hidden', 'true');
  probe.classList.remove('has-prompt', 'at-end');
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0', width: `${cap.offsetWidth}px`, minHeight: '0' });
  cap.after(probe);
  const q = (s) => probe.querySelector(s);
  // 상태 줄(읽는 시간·기다림)은 가장 긴 문구로 재고, 마지막 단계에서는 끝났을 때의 안내도 함께 잰다
  const longest = [tr('status.hold', { n: 10 }), tr('status.wait')].reduce((a, b) => (b.length > a.length ? b : a));
  q('#cap-status').hidden = false;
  q('#cap-status').classList.remove('wait', 'end');
  q('#branch-prompt').hidden = true;
  const play = curPlay(), m = meta();
  let h = 0;
  // 지금 읽기만이 아니라 모든 읽기의 단계를 잰다: 분기점에서 다른 읽기를 골라도 코트 크기가 바뀌지 않게
  for (const id of m ? readIds(play) : [null]) {
    const c = localize(variant(play, id));
    const r = m && (m.reads.find((x) => x.id === id) || m.reads[0]);
    c.steps.forEach((st, k) => {
      q('#cap-step').textContent = tr('cap.step', { k: k + 1, n: c.steps.length });
      q('#cap-title').textContent = st.title;
      q('#cap-text').innerHTML = fmt(st.text);
      const showRead = !!m && k === m.at;
      q('#cap-read').hidden = !showRead;
      if (showRead) {
        q('#cap-read .chip').textContent = tr(state.cp.zone ? 'branch.chip.zone' : 'branch.chip', { label: r.label });
        q('#cap-read .why').innerHTML = fmt(r.why);
      }
      const measure = (text, btn) => { q('#cap-status-text').textContent = text; q('#btn-skip span').textContent = tr(btn); h = Math.max(h, probe.offsetHeight); };
      measure(longest, 'btn.skip');
      if (k === c.steps.length - 1) measure(tr(endKey()), 'btn.replay');
    });
  }
  if (m) {
    probe.classList.add('has-prompt');
    q('#branch-prompt').hidden = false;
    for (const r of m.reads) {
      q('#branch-prompt').innerHTML = readsUI.promptHtml(m, r.id, !!state.cp.zone);
      h = Math.max(h, probe.offsetHeight);
    }
  }
  probe.remove();
  cap.style.minHeight = `${Math.ceil(h)}px`;
}

function showCaption(k) {
  const st = content().steps[k];
  $('#cap-step').textContent = tr('cap.step', { k: k + 1, n: state.cp.steps.length });
  $('#cap-title').textContent = st.title;
  $('#cap-text').innerHTML = fmt(st.text);
  // 분기 직후 단계에는 고른 읽기와 '왜 이렇게 푸는지' 한 줄을 붙인다
  const m = meta();
  const showRead = !!m && k === m.at;
  $('#cap-read').hidden = !showRead;
  if (showRead) {
    const r = m.reads.find((x) => x.id === state.read);
    $('#cap-read .chip').textContent = tr(state.cp.zone ? 'branch.chip.zone' : 'branch.chip', { label: r.label });
    $('#cap-read .why').innerHTML = fmt(r.why);   // [x2] 같은 선수 표기를 칩으로
  }
  $$('#info-steps li:not(.branch-divider)').forEach((li, i) => {
    li.classList.toggle('active', i === k);
    li.classList.toggle('done', i < k);
    if (i === k) li.firstChild.setAttribute('aria-current', 'step');
    else li.firstChild.removeAttribute('aria-current');
  });
}

const endKey = () => (state.cp.zone ? 'status.end.zone' : 'status.end');

// ── 타임라인 (단계별 구간) ────────────────────────────────────
let segEls = [];
function buildTimeline() {
  const cp = state.cp;
  const wrap = $('#tl-segs');
  wrap.innerHTML = '';
  const titles = content().steps.map((st) => st.title);
  const parts = cp.steps.map((st, k) => ({ s0: st.s0, dur: st.dur, tail: false, n: k + 1, title: titles[k] }));
  if (cp.end - cp.total > 0.01) parts.push({ s0: cp.total, dur: cp.end - cp.total, tail: true });
  // 각 구간 아래에 단계 이름을 붙인다 (마지막 슛 이후 구간은 이름 없음)
  segEls = parts.map((part) => {
    const el = document.createElement('div');
    el.className = `tl-seg${part.tail ? ' tail' : ''}`;
    el.style.flex = `${part.dur} 1 0`;
    el.innerHTML = `<div class="tl-bar"><i></i></div>${part.tail ? '' : `<span class="tl-label">${part.n}<span> ${esc(part.title)}</span></span>`}`;
    el._fill = el.querySelector('i');
    el._part = part;
    wrap.append(el);
    return el;
  });
  // 분기점 표시(◆): 읽기가 갈라지는 단계의 왼쪽 끝
  const at = curPlay().reads?.at;
  if (at) segEls[at]?.classList.add('branch');
  fitTimeline();
}

// 단계 이름이 칸에 다 들어가지 않으면 말줄임표 대신 번호만 보인다 (지금 단계는 언제나 이름까지)
function fitTimeline() {
  for (const el of segEls) {
    const lab = el.querySelector('.tl-label');
    if (!lab) continue;
    el.classList.remove('num');
    el.classList.toggle('num', lab.scrollWidth > el.clientWidth);
  }
}

function tFromX(clientX) {
  for (const el of segEls) {
    const r = el.getBoundingClientRect();
    if (clientX <= r.right + 1.5) {
      const f = clamp((clientX - r.left) / r.width, 0, 1);
      return el._part.s0 + f * el._part.dur;
    }
  }
  return state.cp.end;
}

function updateTimeline(t) {
  const k = state.cp.stepIndexAt(Math.min(t, state.cp.total - 1e-6));
  let headX = 0;
  segEls.forEach((el, i) => {
    const { s0, dur } = el._part;
    const f = clamp((t - s0) / dur, 0, 1);
    el._fill.style.width = `${f * 100}%`;
    el.classList.toggle('done', f >= 1);
    const cur = i === k && t < state.cp.total;
    if (cur !== el.classList.contains('cur')) {
      el.classList.toggle('cur', cur);
      // 지금 단계 이름이 칸보다 길면 다음 칸 이름 위로 넘친다. 그 이름은 잠시 숨긴다
      const lab = el.querySelector('.tl-label');
      el.classList.toggle('wide', cur && !!lab && lab.scrollWidth > el.clientWidth);
    }
    if (t >= s0 && (t < s0 + dur || i === segEls.length - 1)) headX = el.offsetLeft + f * el.offsetWidth;
  });
  $('#tl-head').style.left = `${headX}px`;
  const tl = $('#timeline');
  tl.setAttribute('aria-valuenow', Math.round((t / state.cp.end) * 100));
  const step = content().steps[Math.min(k, state.cp.steps.length - 1)];
  const vt = tr('aria.timepos', { cur: t.toFixed(1), total: state.cp.end.toFixed(1), k: Math.min(k, state.cp.steps.length - 1) + 1, title: step?.title ?? '' });
  if (vt !== ui.timepos) { tl.setAttribute('aria-valuetext', vt); ui.timepos = vt; }
}

// ── 재생 제어 ─────────────────────────────────────────────────
// fromLink: 주소(?t=)로 연 첫 작전. 직접 고른 작전이면 다른 순간을 가리키는 ?t=를 지운다
// push: 목록에서 고른 작전은 방문 기록에 남겨 뒤로 가기로 돌아올 수 있게 한다 (↑/↓로 넘겨 보는 것은 남기지 않는다)
function selectPlay(i, autoplay, { fromLink = false, push = false } = {}) {
  closePrompt();
  state.idx = i;
  state.read = readIds(PLAYS[i])[0] ?? null;
  state.readChosen = false;
  state.cp = compiled(PLAYS[i], state.read);
  state.t = 0;
  state.hold = null;
  state.waiting = false;
  state.playing = !!autoplay;
  state.userPaused = false;
  notation.build(state.cp);
  renderInfo();
  snapHeadings();
  if (autoplay) beginStep(0);
  syncPlayBtn();
  if (location.hash.slice(1) !== PLAYS[i].id) history[push ? 'pushState' : 'replaceState'](null, '', `${location.pathname}${location.search}#${PLAYS[i].id}`);
  if (!fromLink) setParam('t', null);
  syncReadParam();
}

function seekStep(k, play) {
  const cp = state.cp;
  closePrompt();
  k = clamp(k, 0, cp.steps.length - 1);
  state.t = cp.steps[k].s0 + 0.001;
  // 단계별 모드에서 단계를 넘기는 것은 멈춤이 아니라 진행이다. 앞서 멈춘 적이 있어도 여기서 풀어, 다음에 자동 모드로 바꾸면 이어서 재생한다
  if (state.readMode === 'step') state.userPaused = false;
  if (play !== undefined) {
    state.playing = play;
    if (play) state.userPaused = false;   // 단계 목록·'보기'로 다시 재생하면 멈춰 둔 상태가 아니다
  }
  state.hold = null;
  state.waiting = false;
  // 아직 읽기를 고르지 않았다면 분기 단계로 건너뛸 때도 선택지를 먼저 보여 준다
  if (k === curPlay().reads?.at && shouldPrompt()) { state.t = cp.steps[k].s0; openPrompt(); return; }
  if (state.playing || state.readMode === 'step') beginStep(k);   // 단계별 모드는 →로 넘겨도 그 단계 앞에서 기다린다
  syncPlayBtn();
}

function restart() {
  closePrompt();
  state.t = 0;
  state.playing = true;
  state.userPaused = false;
  beginStep(0);
  syncPlayBtn();
}

function togglePlay() {
  // 단계별 모드의 선택지는 '지금 탭으로 계속'. 자동 모드의 선택지는 재생/일시정지로 카운트다운을 멈춘다.
  if (state.prompt?.wait) { pickRead(state.read); return; }
  if (state.waiting) { skipWait(); return; }
  if (!state.playing && state.t >= state.cp.end - 0.01) { restart(); return; }
  state.playing = !state.playing;
  state.userPaused = !state.playing;
  syncPlayBtn();
  // 다시 재생하면 카운트다운을 풀어 준다. Safari 등은 재생 버튼을 눌러도 포커스가 선택지에 남아 'focusout'이 오지 않는다
  if (state.prompt && state.playing) state.prompt.held = $('#branch-prompt').matches(':hover');
  // 자동 모드의 선택지에서 멈추면 키보드로 고를 수 있게 지금 읽기 버튼으로 포커스를 옮긴다
  if (state.prompt && !state.playing && !document.activeElement?.closest('input, textarea, select')) focusPrompt();
}

function syncPlayBtn() {
  const b = $('#btn-play');
  b.querySelector('use').setAttribute('href', state.playing ? '#i-pause' : '#i-play');
  b.setAttribute('aria-label', tr(state.playing ? 'aria.pause' : 'aria.play'));
}

function snapHeadings() {
  const off = state.cp.offense(0);
  for (const id of OFF) {
    players[id].heading = Math.atan2(BASKET.x - off[id].x, BASKET.z - off[id].z);
  }
  const def = state.cp.defense(0);
  for (const d of DEF) {
    // 존 수비(맡은 선수 없음)는 공을 본다
    const m = off[state.cp.guardOf(d, 0) ?? state.cp.holderAt(0)] ?? BASKET;
    players[d].heading = Math.atan2(m.x - def[d].x, m.z - def[d].z);
  }
}

// ── 프레임별 장면 적용 ────────────────────────────────────────
const H = 0.05;
let poseT = 0;   // 직전에 그린 시각. 다리와 공 회전은 작전 시간이 흐른 만큼만 움직인다
const airPos = new THREE.Vector3();

// 선수가 들고 있는 공의 자리: 가슴 앞(서 있을 때) → 옆 바닥(드리블) → 머리 위(슛)를 속도와 시각에 따라 섞는다.
// 잡는 순간과 놓는 순간의 앞뒤 0.18초는 날아온(날아갈) 공의 자리와 잇는다. 모두 t만으로 정해져 타임라인을 끌어도 같다
const CATCH_BLEND = 0.18, GATHER = 0.35;   // GATHER: 엔진의 shootingAt이 슛 자세를 시작하는 시점(놓기 전, 초)
const smooth = (x) => { const k = clamp(x, 0, 1); return k * k * (3 - 2 * k); };
function heldBall(id, t, speed, seg) {
  const cp = state.cp, p = players[id], jy = cp.jumpY(id, t);
  const fx = Math.sin(p.heading), fz = Math.cos(p.heading), at = p.root.position;
  const i = cp.bsegs.indexOf(seg), w = Math.min(CATCH_BLEND, (seg.t1 - seg.t0) / 2);
  const hp = handPoint(p);
  ball.position.set(at.x + fx * 1.7, 3.75 + jy, at.z + fz * 1.7);
  ball.position.lerp(airPos.set(hp.x, BALL_R + 2.42 * Math.abs(Math.cos((Math.PI * t) / 0.5)), hp.z), smooth((speed - 1) / 4));
  if (cp.bsegs[i + 1]?.type === 'shot') ball.position.lerp(airPos.set(at.x + fx * 0.5, 7.7 + jy, at.z + fz * 0.5), smooth((t - (seg.t1 - GATHER)) / 0.24));
  const toward = (s, when, left) => {
    if (!s || s.type === 'hold' || left >= w) return;
    const a = ballAir(s, when);
    ball.position.lerp(airPos.set(a.x, a.y, a.z), smooth(1 - left / w));
  };
  toward(cp.bsegs[i - 1], seg.t0, t - seg.t0);
  toward(cp.bsegs[i + 1], seg.t1, seg.t1 - t);
}

function applyState(t, dt) {
  const moved = clamp(Math.abs(t - poseT), 0, 0.05);
  poseT = t;
  const cp = state.cp;
  const k = cp.stepIndexAt(Math.max(0, t));
  const inPlay = t <= cp.total;
  const off = cp.offense(t), offA = cp.offense(t - H), offB = cp.offense(t + H);
  const def = cp.defense(t), defA = cp.defense(t - H), defB = cp.defense(t + H);
  const bseg = cp.ballSegAt(t);
  const holder = bseg.type === 'hold' ? bseg.who : null;
  const air = holder ? null : ballAir(bseg, t);
  const ballXZ = holder ? off[holder] : air;

  const speeds = {};
  for (const id of OFF) {
    const vx = (offB[id].x - offA[id].x) / (2 * H), vz = (offB[id].z - offA[id].z) / (2 * H);
    const speed = Math.hypot(vx, vz);
    speeds[id] = speed;
    const p = off[id];
    let heading;
    if (speed > 2.5) heading = Math.atan2(vx, vz);
    else if (holder === id || !ballXZ) heading = Math.atan2(BASKET.x - p.x, BASKET.z - p.z);
    else heading = Math.atan2(ballXZ.x - p.x, ballXZ.z - p.z);
    const scr = cp.screenAt(id, t);
    const shooting = cp.shootingAt(id, t);
    let stance = 'run';
    if (shooting) stance = 'shoot';
    else if (scr) stance = 'screen';
    else if (holder === id) stance = speed > 2.5 ? 'dribble' : 'hold';
    if (scr && scr.face) heading = Math.atan2(scr.face.x - p.x, scr.face.z - p.z);
    posePlayer(players[id], {
      x: p.x, z: p.z, y: cp.jumpY(id, t), heading, speed, t: performance.now() / 1000, stance,
      focus: inPlay && cp.focus[k].has(id), screenFace: scr ? scr.face : null, clock: t, moved,
    }, dt);
  }
  for (const d of DEF) {
    const pl = players[d];
    pl.root.visible = state.showDef;
    if (!state.showDef) { pl.wall.visible = false; continue; }
    const vx = (defB[d].x - defA[d].x) / (2 * H), vz = (defB[d].z - defA[d].z) / (2 * H);
    const speed = Math.hypot(vx, vz);
    const p = def[d];
    const g = cp.guardOf(d, t);
    const man = g ? off[g] : null;
    const onBall = !!g && holder === g && dist2(p, man) < 7;
    let heading;
    if (speed > 9) heading = Math.atan2(vx, vz);
    else if (!man) {
      // 존 수비: 공을 본다. 공이 바로 옆(4 ft 안)을 날아가는 동안에는 림 쪽을 등지지 않도록 림을 본다
      const look = !ballXZ || (!holder && dist2(p, ballXZ) < 4) ? BASKET : ballXZ;
      heading = Math.atan2(look.x - p.x, look.z - p.z);
    } else if (onBall || !ballXZ) heading = Math.atan2(man.x - p.x, man.z - p.z);
    else {
      const mx = (man.x + ballXZ.x) / 2, mz = (man.z + ballXZ.z) / 2;
      heading = Math.atan2(mx - p.x, mz - p.z);
    }
    posePlayer(pl, {
      x: p.x, z: p.z, y: 0, heading, speed, t: performance.now() / 1000,
      stance: onBall || speed < 5 ? 'defend' : 'run', focus: false, screenFace: null, clock: t, moved,
    }, dt);
  }
  for (const id of [...OFF, ...DEF]) players[id].label.visible = state.showLabels;
  // 번호는 점프를 따라 올라가고, 점퍼를 던질 때는 머리 위의 공을 가리지 않게 조금 더 올린다 (림 앞 덩크·레이업은 백보드와 겹치므로 그대로)
  for (const id of OFF) {
    const next = holder === id && cp.shootingAt(id, t) ? cp.bsegs[cp.bsegs.indexOf(bseg) + 1] : null;
    const y = LABEL_Y + cp.jumpY(id, t) + (next?.kind === 'jumper' ? 1.4 : 0);
    players[id].label.position.y += (y - players[id].label.position.y) * Math.min(1, dt * 14);
  }

  // 공
  if (holder) {
    heldBall(holder, t, speeds[holder], bseg);
    if (speeds[holder] > 2.5) ball.rotation.x += moved * 6;
  } else {
    ball.position.set(air.x, air.y, air.z);
    ball.rotation.x -= moved * (bseg.type === 'shot' ? 14 : 8);
  }
  ball.position.y = Math.max(ball.position.y, BALL_R);

  // 그물 흔들림
  if (court) {
    const n = court.net;
    if (bseg.type === 'drop' && t - bseg.t0 < 0.7) {
      const s = Math.sin((Math.PI * (t - bseg.t0)) / 0.7);
      n.scale.set(1 - 0.15 * s, 1 + 0.3 * s, 1 - 0.15 * s);
      n.position.y = 10 - 0.75 * (1 + 0.3 * s);
    } else {
      n.scale.set(1, 1, 1);
      n.position.y = 9.25;
    }
  }
  notation.update(t, cp, dt);
  // 존 모양 선: 표기와 수비가 모두 보일 때만
  notation.updateZone(cp.zone && notation.visible && state.showDef ? def : null, cp.zone?.outline);
}

// ── 득점 팝업 ─────────────────────────────────────────────────
let popTimer = 0;
function checkScore(prev, t) {
  for (const s of state.cp.scores) {
    if (prev < s.t && t >= s.t) {
      const el = $('#score-pop');
      const label = tr(s.kind === 'dunk' ? 'score.dunk' : s.pts === 3 ? 'score.three' : s.kind === 'layup' ? 'score.layup' : 'score.jumper');
      el.innerHTML = `+${s.pts}<small>${label}</small>`;
      el.classList.add('show');
      clearTimeout(popTimer);
      popTimer = setTimeout(() => { el.classList.remove('show'); popTimer = setTimeout(() => { el.textContent = ''; }, 500); }, 1400);
    }
  }
}

// ── UI 갱신 ───────────────────────────────────────────────────
const ui = { status: null, statusText: '', bar: -1, time: '', bug: null };

// 스코어 버그: situation이 있는 작전만 보인다. 연장(5쿼터부터)은 '연장' / 'OT'
function renderScoreBug(bug) {
  $('#score-bug').hidden = !bug;
  $('header.toolbar').classList.toggle('has-bug', !!bug);
  if (!bug) return;
  const period = bug.period > 4 ? tr('bug.ot') : tr('bug.period', { n: bug.period });
  $('#sb-period').textContent = period;
  $('#sb-clock').textContent = bug.clock;
  $('#sb-clock').classList.toggle('urgent', bug.urgent);
  $('#sb-o').textContent = bug.score[0];
  $('#sb-d').textContent = bug.score[1];
  $('#sb-shot').hidden = bug.shot == null;
  $('#sb-shot').textContent = bug.shot ?? '';
  $('#sb-shot').title = tr('bug.shot');
  $('#sb-shot').dataset.label = tr('bug.shotlabel');
  $('#sb-sr').textContent = tr('aria.scorebug', { period, clock: bug.clock, o: bug.score[0], d: bug.score[1] })
    + (bug.shot == null ? '' : tr('aria.scorebug.shot', { s: bug.shot }));
}
const RING = 2 * Math.PI * 8;   // 캡션 옆 원형 카운트다운의 둘레 (r = 8)
// 화면에 그릴 시각. 분기점 선택지가 떠 있으면 분기 직전(마지막 공유 단계)을 보여 줘 기본 답을 미리 드러내지 않는다
let promptOnScreen = true;   // 분기 선택지가 화면에 보이는지 (IntersectionObserver)
const viewT = () => (state.prompt ? Math.max(0, branchTime(curPlay()) - 1e-3) : state.t);

function updateUI() {
  const cp = state.cp;
  const t = Math.max(0, viewT());
  // 분기점 선택지가 떠 있는 동안에는 답을 미리 보여 주지 않도록 마지막 공유 단계의 설명을 유지한다
  const k = state.prompt ? curPlay().reads.at - 1 : cp.stepIndexAt(Math.min(t, cp.total - 1e-6));
  if (k !== state.stepShown) { showCaption(k); state.stepShown = k; }
  updateTimeline(t);
  const tt = t.toFixed(1);
  if (tt !== ui.time) { $('#time-cur').textContent = tt; ui.time = tt; }

  // 읽는 시간 / 대기 상태 표시
  let status = null, text = '', bar = 0;
  if (state.hold) {
    status = 'hold';
    text = tr('status.hold', { n: Math.ceil(state.hold.remaining) });
    bar = 1 - state.hold.remaining / state.hold.total;
  } else if (state.waiting) {
    status = 'wait';
    text = tr('status.wait');
  } else if (atEnd()) {
    status = 'end';
    text = tr(endKey());
  }
  if (status === 'hold' && !state.playing) { status = null; text = ''; bar = 0; }   // 멈춰 있는 동안에는 흐르지 않는 카운트다운을 보이지 않는다
  if (status !== ui.status) {
    $('#cap-status').hidden = !status;
    $('#cap-status').classList.toggle('wait', status === 'wait');
    $('#cap-status').classList.toggle('end', status === 'end');
    $('#caption').classList.toggle('at-end', status === 'end');
    const label = $('#btn-skip span');
    label.dataset.i18n = status === 'end' ? 'btn.replay' : 'btn.skip';
    label.textContent = tr(label.dataset.i18n);
    ui.status = status;
  }
  if (text !== ui.statusText) { $('#cap-status-text').textContent = text; ui.statusText = text; }
  if (Math.abs(bar - ui.bar) > 0.002) { $('#cap-ring-fill').style.strokeDashoffset = `${RING * (1 - bar)}`; ui.bar = bar; }
  if (state.prompt) readsUI.setPromptProgress(state.prompt.wait ? null : 1 - state.prompt.remaining / state.prompt.total);

  // 스코어 버그는 타임라인 시각을 따르므로 읽는 시간·분기점에서 멈춰 있으면 시계도 멈춘다. 바뀔 때만 다시 쓴다
  const bug = scoreBugView(cp.play, cp, t);
  const bugKey = bug && `${getLang()}|${bug.period}|${bug.clock}|${bug.urgent}|${bug.shot}|${bug.score}`;
  if (bugKey !== ui.bug) { renderScoreBug(bug); ui.bug = bugKey; }
}

// ── 이벤트 ───────────────────────────────────────────────────
// 언어 전환: 정적 문구, 목록, 설명을 다시 그린다 (재생 위치와 상태는 그대로)
function setLanguage(l) {
  setLang(l);
  applyStatic();
  syncLangButtons();
  library.render(PLAYS[state.idx]?.id);
  renderInfo();
  if (state.prompt) {
    readsUI.showPrompt(meta(), state.read, !!state.cp.zone);
    state.prompt.held = $('#branch-prompt').matches(':hover');
  }
  syncPlayBtn();
  syncThemeBtn();
  ui.statusText = null;
  const params = new URLSearchParams(location.search);
  if (params.has('lang')) {
    params.set('lang', getLang());
    history.replaceState(null, '', `${location.pathname}?${params}${location.hash}`);
  }
  savePrefs();
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
rig.reduceMotion = reducedMotion.matches;
reducedMotion.addEventListener('change', (e) => { rig.reduceMotion = e.matches; });
function syncCamButtons(mode) {
  $$('.cam-bar button').forEach((b) => {
    b.classList.toggle('on', b.dataset.cam === mode);
    b.setAttribute('aria-pressed', String(b.dataset.cam === mode));
  });
}
function syncLangButtons() {
  $$('.lang-bar button').forEach((b) => {
    b.classList.toggle('on', b.dataset.lang === getLang());
    b.setAttribute('aria-pressed', String(b.dataset.lang === getLang()));
  });
}
function setCam(mode) {
  rig.setMode(mode, ball.position);
  court.fadeSupport(mode === 'baseline');
  syncCamButtons(mode);
  setParam('cam', mode === 'coach' ? null : mode);
}
function setSeg(sel, value) {
  $$(`${sel} button`).forEach((b) => {
    b.classList.toggle('on', b.dataset.v === String(value));
    b.setAttribute('aria-pressed', String(b.dataset.v === String(value)));
  });
}
function setToggle(id, on) {
  $(id).setAttribute('aria-pressed', String(on));
}
function currentStep() {
  return state.cp.stepIndexAt(Math.min(state.t, state.cp.total - 1e-6));
}
function prevStep() {
  const k = currentStep();
  seekStep(state.t - state.cp.steps[k].s0 > 0.5 ? k : k - 1);
}
function nextStep() {
  if (state.prompt) { pickRead(state.read); return; }
  const cp = state.cp;
  const k = currentStep();
  if (k >= cp.steps.length - 1) {
    closePrompt();
    state.t = cp.end; state.playing = false; state.hold = null; state.waiting = false; syncPlayBtn();
  } else seekStep(k + 1);
}

function stepPlay(dir) {
  const order = library.order();
  const list = order.length ? order : PLAYS.map((_, i) => i);
  const at = list.indexOf(state.idx);
  const next = at < 0 ? list[dir > 0 ? 0 : list.length - 1] : list[(at + dir + list.length) % list.length];
  library.reveal(PLAYS[next].id);
  selectPlay(next, true);
}

function bindUI() {
  $('#btn-play').addEventListener('click', togglePlay);
  $('#btn-restart').addEventListener('click', restart);
  $('#btn-prev').addEventListener('click', prevStep);
  $('#btn-next').addEventListener('click', nextStep);
  $('#btn-skip').addEventListener('click', skipWait);
  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#btn-library').addEventListener('click', openLibrary);
  $('#btn-sheet-close').addEventListener('click', () => sheet.close());
  // 시트 바깥(배경)을 누르면 닫는다. 시트 안쪽은 .sheet-inner가 채우므로 대상이 dialog 자체일 때만 배경이다.
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  // 타임라인 드래그
  const tl = $('#timeline');
  const scrubTo = (e) => { state.t = tFromX(e.clientX); };
  tl.addEventListener('pointerdown', (e) => {
    closePrompt();
    state.scrubbing = true;
    state.playing = false;
    // 타임라인을 끌면 재생이 멈춘 채로 남는다 (읽기 모드를 바꿔도 다시 시작하지 않게).
    // 단계별 모드는 원래 단계마다 기다리므로 멈춘 것으로 치지 않는다
    state.userPaused = state.readMode !== 'step';
    state.hold = null;
    state.waiting = false;
    syncPlayBtn();
    tl.setPointerCapture(e.pointerId);
    scrubTo(e);
  });
  tl.addEventListener('pointermove', (e) => { if (state.scrubbing) scrubTo(e); });
  const endScrub = () => { state.scrubbing = false; };
  tl.addEventListener('pointerup', endScrub);
  tl.addEventListener('pointercancel', endScrub);

  let speedByPointer = false;
  $('#speed').addEventListener('pointerdown', () => { speedByPointer = true; });
  $('#speed').addEventListener('keydown', () => { speedByPointer = false; });
  $('#speed').addEventListener('change', (e) => {
    state.speed = +e.target.value; savePrefs();
    if (speedByPointer) e.target.blur();
  });
  $$('#read-mode button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.v === state.readMode) return;   // 지금 모드를 다시 눌러도 카운트다운이 처음부터 시작하지 않는다
    state.readMode = b.dataset.v;
    setSeg('#read-mode', state.readMode);
    if (state.readMode === 'step' && state.hold) { state.waiting = true; state.playing = false; syncPlayBtn(); }
    if (state.readMode === 'off' || state.readMode === 'step') state.hold = null;
    if (state.readMode !== 'step' && state.waiting) {
      if (state.userPaused) state.waiting = false;   // 직접 멈춰 둔 재생은 모드를 바꿔도 다시 시작하지 않는다
      else skipWait();
    }
    // 분기점 선택지가 열려 있으면: 끄기는 지금 탭으로 계속, 그 외에는 새 모드에 맞춰 다시 연다
    if (state.prompt) {
      if (state.readMode === 'off') {
        const paused = state.userPaused;
        pickRead(state.read, true);
        if (paused) { state.playing = false; state.userPaused = true; syncPlayBtn(); }   // 직접 멈춘 재생은 멈춘 채로
      } else {
        // 단계별 모드에서 기다리던 선택지는 자동 모드로 바꾸면 카운트다운을 시작한다. 직접 멈춘 선택지는 멈춘 채로 둔다
        const wasWaiting = state.prompt.wait, wasPlaying = state.playing;
        openPrompt();
        if (state.readMode !== 'step') { state.playing = wasPlaying || (wasWaiting && !state.userPaused); syncPlayBtn(); }
      }
    }
    savePrefs();
  }));
  const bindToggle = (id, get, set) => $(id).addEventListener('click', () => { set(!get()); setToggle(id, get()); savePrefs(); });
  bindToggle('#tg-def', () => state.showDef, (v) => { state.showDef = v; });
  bindToggle('#tg-labels', () => state.showLabels, (v) => { state.showLabels = v; });
  bindToggle('#tg-loop', () => state.loop, (v) => { state.loop = v; });
  bindToggle('#tg-notes', () => notation.visible, (v) => { notation.visible = v; });
  $$('.cam-bar button').forEach((b) => b.addEventListener('click', () => setCam(b.dataset.cam)));
  $$('.lang-bar button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.lang === getLang()) return;
    langPref = b.dataset.lang;
    setLanguage(b.dataset.lang);
  }));
  // 선택지가 화면에 보일 때만 자동 모드 카운트다운이 흐른다 (휴대폰에서 화면 아래에 있으면 기다린다)
  new IntersectionObserver((es) => { const e = es[es.length - 1]; promptOnScreen = e.isIntersecting && e.intersectionRatio >= 0.5; },
    { threshold: [0, 0.5, 1] }).observe($('#branch-prompt'));
  // 선택지 위에 마우스나 키보드 포커스가 있으면 자동 모드 카운트다운을 멈춘다
  const bp = $('#branch-prompt');
  const holdPrompt = (on) => { if (state.prompt) state.prompt.held = on; };
  bp.addEventListener('pointerenter', () => holdPrompt(true));
  bp.addEventListener('pointerleave', () => holdPrompt(bp.contains(document.activeElement)));
  bp.addEventListener('focusin', () => holdPrompt(true));
  bp.addEventListener('focusout', (e) => holdPrompt(bp.contains(e.relatedTarget) || bp.matches(':hover')));
  // 단축키 안내가 열리면 그 안으로 포커스를 옮긴다(닫으면 브라우저가 돌려준다)
  let keysOpen = false;
  $('#keys-pop').addEventListener('toggle', (e) => { keysOpen = e.newState === 'open'; if (keysOpen) $('#keys-pop .round-btn')?.focus(); });
  // 안내 창은 배경을 어둡게 덮으므로 Tab이 뒤쪽 페이지로 빠지지 않게 한다 (안에 있는 버튼은 닫기 하나)
  $('#keys-pop').addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); $('#keys-pop .round-btn')?.focus(); } });
  // 화면 높이가 낮은 노트북: 재생 설정 줄을 버튼 뒤로 접는다
  const controls = $('.controls'), setBtn = $('#btn-settings');
  const showSettings = (open) => { controls.classList.toggle('show-settings', open); setBtn.setAttribute('aria-expanded', String(open)); };
  setBtn.addEventListener('click', () => showSettings(!controls.classList.contains('show-settings')));
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.controls')) showSettings(false); });
  controls.addEventListener('keydown', (e) => { if (e.key === 'Escape' && controls.classList.contains('show-settings')) { showSettings(false); setBtn.focus(); } });
  // 건너뛰기 링크: 재생 버튼으로 바로
  $('.skip-link')?.addEventListener('click', (e) => { e.preventDefault(); $('#btn-play').focus(); });

  // 마우스로 누른 버튼에 포커스가 남아 있어도 Space는 재생/일시정지다. 키를 뗄 때 그 버튼이 눌리지 않게 한다
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ' && e.target.closest?.('button') && !keyBelongsToTarget(e.target, ' ', focusFromPointer)) e.preventDefault();
  });
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const item = e.target.closest?.('.play-item');
    const upDown = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    // 단축키 안내나 목록 시트가 떠 있으면 뒤쪽 화면을 조작하지 않는다
    if (keysOpen && e.key !== '?') return;
    if (sheet.open && !(upDown && item)) return;
    // 분기 선택지와 읽기 탭 안에서는 화살표가 버튼 사이를 옮겨 다닌다(작전이 바뀌지 않게).
    // 선택지는 ←/→/↑/↓ 모두, 읽기 탭은 ↑/↓만 (←/→는 그대로 이전·다음 단계)
    const group = typeof e.target?.closest === 'function' && e.target.closest('#branch-prompt .bp-options, #read-tabs');
    if (group && e.target.closest('button')) {
      const bs = [...group.querySelectorAll('button')];
      const j = roveIndex(bs.length, bs.indexOf(e.target.closest('button')), e.key, group.id !== 'read-tabs');
      if (j >= 0) { e.preventDefault(); bs[j].focus(); return; }
    }
    // 캡션의 '바로 재생 Enter'는 재생 버튼에 포커스가 있을 때도 그대로 통한다 (재생 버튼을 눌러 멈추는 대신)
    if (e.key === 'Enter' && e.target.id === 'btn-play' && state.hold && state.playing) { e.preventDefault(); skipWait(); return; }
    if (keyBelongsToTarget(e.target, e.key, focusFromPointer)) return;
    // 타임라인(슬라이더)에서는 ↑/↓도 단계를, Home/End는 처음과 끝을 오간다
    if (e.target === $('#timeline') && (upDown || e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      if (e.key === 'ArrowUp') nextStep();
      else if (e.key === 'ArrowDown') prevStep();
      else if (e.key === 'Home') seekStep(0);
      else { closePrompt(); state.t = state.cp.end; state.playing = false; state.hold = null; state.waiting = false; syncPlayBtn(); }
      return;
    }
    const cams = ['coach', 'broadcast', 'top', 'baseline', 'follow'];
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'Enter') { e.preventDefault(); skipWait(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prevStep(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); nextStep(); }
    else if (upDown) {
      // 작전 넘기기는 목록의 작전이나 빈 곳(또는 마우스로 누른 버튼)에서만. 키보드로 다른 버튼에 있거나,
      // 목록이 옆에 없는 좁은 화면(확대 포함)에서는 ↑/↓가 페이지를 스크롤한다
      const free = !e.target.closest || e.target === document.body || e.target === document.documentElement || focusFromPointer;
      if (!item && (mobileMQ.matches || !free)) return;
      e.preventDefault();
      stepPlay(e.key === 'ArrowUp' ? -1 : 1);
      if (item) library.focusActive();   // 목록에 포커스가 있었으면 포커스도 새 작전으로 따라간다
    }
    else if (e.key === 'r' || e.key === 'R') restart();
    else if (e.key === 'd' || e.key === 'D') $('#tg-def').click();
    else if (e.key === 'n' || e.key === 'N') $('#tg-notes').click();
    else if (e.key === 'l' || e.key === 'L') $('#tg-labels').click();
    else if (e.key === 't' || e.key === 'T') toggleTheme();
    else if (e.key === '?') $('#keys-pop').togglePopover?.();
    else if (e.key === '/') { e.preventDefault(); openLibrary(); library.focusSearch(); }
    else if (cams[+e.key - 1]) setCam(cams[+e.key - 1]);
  });

  // 주소가 바뀌면(직접 고침, 뒤로·앞으로 가기) 그 작전과 읽기를 연다. 카메라와 언어는 지금 것을 그대로 주소에 맞춘다
  const openFromUrl = () => {
    const raw = location.hash.slice(1), read = new URLSearchParams(location.search).get('read');
    const i = PLAYS.findIndex((p) => p.id === raw.toLowerCase());
    if (i < 0) { history.replaceState(null, '', `${location.pathname}${location.search}#${PLAYS[state.idx].id}`); return; }
    if (raw !== PLAYS[i].id) history.replaceState(null, '', `${location.pathname}${location.search}#${PLAYS[i].id}`);
    if (i === state.idx) return;
    selectPlay(i, true);
    if (read && readIds(curPlay()).slice(1).includes(read)) selectRead(read);
    setParam('cam', rig.mode === 'coach' ? null : rig.mode);
    if (new URLSearchParams(location.search).has('lang')) setParam('lang', getLang());
  };
  window.addEventListener('hashchange', openFromUrl);
  window.addEventListener('popstate', openFromUrl);

  new ResizeObserver(() => {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // 코트가 잘리거나 눈에 띄게 작아졌을 때만 부드럽게 다시 맞춘다 (rig.refit)
    rig.refit();
  }).observe(viewport);
  let capW = 0;
  new ResizeObserver(() => { const w = $('#caption').offsetWidth; if (w && w !== capW) { capW = w; fitCaption(); fitTimeline(); } }).observe($('#caption'));
  desktopMQ.addEventListener('change', fitCaption);
}

// ── 시작 ─────────────────────────────────────────────────────
let last = performance.now();
let prevT = 0;

// 재생 시간 진행: 읽는 시간(hold) 동안은 타임라인을 멈추고 실제 시간만 흐른다
function advance(dt) {
  const cp = state.cp;
  if (state.playing) {
    if (state.prompt) {
      // 분기점 선택지: 자동 모드면 읽는 시간이 지나 지금 탭으로 계속한다
      if (!state.prompt.wait && !state.prompt.held && promptOnScreen) {
        state.prompt.remaining -= dt;
        if (state.prompt.remaining <= 0) pickRead(state.read, true);
      }
    } else if (state.hold) {
      state.hold.remaining -= dt;
      if (state.hold.remaining <= 0) state.hold = null;
    } else {
      const k0 = cp.stepIndexAt(state.t);
      state.t += dt * state.speed;
      if (state.t < cp.total) {
        const k1 = cp.stepIndexAt(state.t);
        if (k1 !== k0) {
          state.t = cp.steps[k1].s0;
          if (k1 === curPlay().reads?.at && shouldPrompt()) openPrompt();
          else beginStep(k1);
        }
      } else if (state.t >= cp.end) {
        if (state.loop) restart();
        else { state.t = cp.end; state.playing = false; syncPlayBtn(); }
      }
    }
  }
}

// 슛이나 림으로 띄운 패스가 날아가는 중 (공 추적 카메라용)
const ballAtRim = (t) => { const s = state.cp.ballSegAt(t); return s.type === 'shot' || s.type === 'drop' || s.kind === 'lob'; };

// 그림자 맵은 무언가 움직였을 때만 다시 그린다. 멈춘 화면에서 매 프레임 그리면 휴대폰 배터리만 쓴다.
// 자세 전환(방향 돌리기)이 끝날 때까지 0.7초는 더 그린다
renderer.shadowMap.autoUpdate = false;
const drawn = { t: -1, cp: null, def: null, mode: null, at: 0 };
renderer.domElement.addEventListener('webglcontextrestored', () => { drawn.t = -1; });   // 새 컨텍스트에는 그림자 맵이 비어 있다
function refreshShadows(now) {
  const t = viewT();
  if (t !== drawn.t || state.cp !== drawn.cp || state.showDef !== drawn.def || rig.mode !== drawn.mode) Object.assign(drawn, { t, cp: state.cp, def: state.showDef, mode: rig.mode, at: now });
  if (now - drawn.at < 700) renderer.shadowMap.needsUpdate = true;
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  advance(dt);
  checkScore(prevT, state.t);
  prevT = state.t;
  // 다른 배율의 모니터로 옮기거나 확대하면 픽셀 비율이 바뀐다
  const pr = Math.min(devicePixelRatio, 2);
  if (pr !== renderer.getPixelRatio()) { renderer.setPixelRatio(pr); renderer.setSize(viewport.clientWidth, viewport.clientHeight, false); }
  applyState(viewT(), dt);
  rig.update(dt, ball.position, ballAtRim(viewT()));
  sizeLabels();
  refreshShadows(now);
  renderer.render(scene, camera);
  updateUI();
}

// 번호 라벨은 멀어도(전술판, 휴대폰) 화면에서 일정 크기보다 작아지지 않게 키운다.
// 전술판에서는 번호를 읽는 것이 목적이라 크게, 비스듬한 카메라에서는 겹치지 않게 조금 작게 둔다
const LABEL_MIN_PX = { top: 20, other: 16 };
const BALL_MIN_PX = 9;   // 공은 화면에서 이만큼은 되게 (1.6배까지만)
const labelPos = new THREE.Vector3();
function sizeLabels() {
  const h = renderer.domElement.clientHeight;
  if (!h) return;
  const perPx = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / h;
  const minPx = rig.mode === 'top' ? LABEL_MIN_PX.top : LABEL_MIN_PX.other;
  ball.scale.setScalar(clamp((BALL_MIN_PX * perPx * ball.position.distanceTo(camera.position)) / (2 * BALL_R), 1, 1.6));
  const seg = state.cp.ballSegAt(viewT()), holder = seg.type === 'hold' ? seg.who : null;
  halo.visible = false;
  for (const id of [...OFF, ...DEF]) {
    const l = players[id]?.label;
    if (!l?.visible) continue;
    l.getWorldPosition(labelPos);
    const s = Math.max(LABEL_SIZE, minPx * perPx * labelPos.distanceTo(camera.position));
    l.scale.set(s, s, 1);
    l.renderOrder = id === holder ? 22 : 20;
    if (id === holder) { halo.visible = true; halo.position.copy(labelPos); halo.scale.set(s * 1.36, s * 1.36, 1); }
  }
}

// 캔버스 텍스처(바닥 로고, 번호 라벨)에 쓰는 웹폰트가 실제로 로드될 때까지 기다린다.
// 스타일시트가 늦게 파싱되면 fonts.load()가 빈 결과로 바로 끝나므로, 로드된 FontFace를 직접 확인한다.
const CANVAS_WEIGHTS = [400, 600];
async function waitForFonts(timeout = 3000) {
  const loaded = (w) => [...document.fonts].some((f) => {
    if (f.family.replace(/["']/g, '') !== 'Rubik' || f.status !== 'loaded') return false;
    const [lo, hi = lo] = String(f.weight).split(' ').map(Number);   // '600' 또는 '300 900'
    return lo <= w && w <= hi;
  });
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    try {
      await Promise.all(CANVAS_WEIGHTS.map((w) => document.fonts.load(`${w} 40px "Rubik"`, '3D Hoops Playbook X1')));
    } catch { /* 무시하고 재시도 */ }
    if (CANVAS_WEIGHTS.every(loaded)) return;
    await new Promise((r) => setTimeout(r, 120));
  }
}

// 스토어(앱) 빌드는 <html data-build="store">로 표시되며, 앱용 면책 문구와 라이선스 링크를 쓴다
const IS_STORE = document.documentElement.dataset.build === 'store';

async function init() {
  if (IS_STORE) {
    $('.disclaimer').dataset.i18n = 'disclaimer.store';
    $('#licenses-link').hidden = false;
  }
  applyStatic();
  applyTheme();
  syncLangButtons();
  await waitForFonts();
  for (const id of [...OFF, ...DEF]) {
    const p = createPlayer(id);
    players[id] = p;
    scene.add(p.root, p.wall);
  }
  court = buildCourt(scene, renderer, { hiRes: !isSmall, theme: currentTheme() });
  mountLibrary();
  mobileMQ.addEventListener('change', mountLibrary);
  library.render(PLAYS[state.idx]?.id);
  bindUI();
  $('#speed').value = String(state.speed);
  setSeg('#read-mode', state.readMode);
  setToggle('#tg-def', state.showDef);
  setToggle('#tg-labels', state.showLabels);
  setToggle('#tg-loop', state.loop);
  setToggle('#tg-notes', notation.visible);
  const w = viewport.clientWidth, h = viewport.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  // ?cam=top&t=3.5 처럼 카메라와 특정 순간을 지정해 열 수 있다
  const params = new URLSearchParams(location.search);
  const cam = params.get('cam');
  rig.jump('coach');
  syncCamButtons('coach');
  if (cam && $(`.cam-bar [data-cam="${cam}"]`)) {
    rig.jump(cam, ball.position);
    syncCamButtons(cam);
  } else if (params.has('cam')) setParam('cam', null);   // 모르는 카메라는 주소에서 지운다 (공유되지 않게)
  if (params.has('lang') && params.get('lang') !== getLang()) setParam('lang', null);
  court.fadeSupport(rig.mode === 'baseline');
  const hashId = location.hash.slice(1).toLowerCase();   // #Hammer도 해머로 연다 (selectPlay가 주소를 #hammer로 고친다)
  const fromHash = PLAYS.findIndex((p) => p.id === hashId);
  // 모르는 작전이면 첫 작전으로 열고, 그 작전을 위한 ?t=는 쓰지 않는다
  const linkOk = !hashId || fromHash >= 0;
  selectPlay(fromHash >= 0 ? fromHash : 0, false, { fromLink: true });
  // ?read=switch: 처음부터 그 읽기로 연다 (모르는 id면 기본)
  const read0 = params.get('read');
  if (read0 && readIds(curPlay()).slice(1).includes(read0)) selectRead(read0);
  const startT = parseFloat(params.get('t'));
  if (linkOk && startT >= 0) { state.t = Math.min(startT, state.cp.end); prevT = state.t; }
  else if (params.has('t')) setParam('t', null);   // 모르는 작전이거나 숫자가 아닌 시각(?t=abc, ?t=-3)
  requestAnimationFrame(frame);
  $('#loading').classList.add('hide');
  setTimeout(() => { if (state.t === 0 && !state.playing && !state.waiting) { state.playing = true; beginStep(0); syncPlayBtn(); } }, 900);

  // 디버깅용: 탭이 백그라운드여도 특정 시점을 강제로 그려 볼 수 있다
  window.__playbook = {
    state, rig, camera, notation, selectPlay, selectRead, setCam, advance, readTime, toggleTheme,
    renderNow(frames = 12) {
      for (let i = 0; i < frames; i++) { applyState(state.t, 1 / 30); rig.update(1 / 30, ball.position, ballAtRim(state.t)); }
      sizeLabels();
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
      updateUI();
    },
  };
  document.documentElement.classList.remove('app-failed');   // 다 준비됐으면 앞서 난 엉뚱한 오류로 화면을 숨기지 않는다
}

// init은 비동기라 그 안의 오류는 'error'가 아니라 거부된 프로미스로 온다. 로딩 화면에 실패 안내를 띄운다
init().catch((err) => {
  document.documentElement.classList.add('app-failed');
  console.error(err);
});
