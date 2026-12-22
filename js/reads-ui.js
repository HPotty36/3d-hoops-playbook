// 수비 대응별 분기 UI: 타임라인 위의 읽기 탭과, 분기점에서 코트 위에 뜨는 선택지.
// 재생 상태는 main.js가 갖고, 여기서는 그리기와 클릭 전달만 한다.
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// 한국어 조사 '(으)로': 받침이 없거나 ㄹ 받침이면 '로', 그 밖의 받침이면 '으로'. 한글로 끝나지 않으면 '(으)로'
export function josaRo(word) {
  const c = String(word).trim().slice(-1).charCodeAt(0);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return '(으)로';
  const jong = (c - 0xac00) % 28;
  return jong === 0 || jong === 8 ? '로' : '으로';
}

// meta: reads.js의 readMeta() 결과(없으면 null). fmt: [1]/[x1]/**굵게** 표기를 HTML로 바꾸는 함수.
export function createReadsUI({ tabs, prompt, tr, fmt, onTab, onPick }) {
  const bar = tabs.parentElement;
  let current = null;

  function render(meta, currentId) {
    current = currentId;
    bar.hidden = !meta;
    if (!meta) { tabs.innerHTML = ''; return; }
    // 같은 읽기 목록이면 버튼을 다시 만들지 않는다(키보드 포커스가 그대로 남도록)
    const same = tabs.children.length === meta.reads.length
      && meta.reads.every((r, i) => tabs.children[i].dataset.read === r.id && tabs.children[i].textContent === r.label);
    if (same) { setCurrent(currentId); return; }
    tabs.innerHTML = meta.reads.map((r) =>
      `<button type="button" data-read="${r.id}" aria-pressed="${r.id === currentId}">${esc(r.label)}</button>`).join('');
    tabs.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => onTab(b.dataset.read)));
  }

  function setCurrent(id) {
    current = id;
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.read === id)));
    prompt.querySelectorAll('.bp-options button').forEach((b) => b.classList.toggle('current', b.dataset.read === id));
  }

  // 선택지가 무슨 뜻인지 한 줄로. 처음에는 지금 읽기, 마우스나 포커스가 올라간 선택지가 있으면 그 설명
  const descHtml = (r) => (r?.desc ? `<b>${esc(r.label)}</b>${fmt(r.desc)}` : '');

  // zone: 존 수비 작전이면 '공격 해법 고르기'
  function promptHtml(meta, currentId, zone = false) {
    const cur = meta.reads.find((r) => r.id === currentId) || meta.reads[0];
    return `
      <p class="sr-only">${esc(tr(zone ? 'branch.title.zone' : 'branch.title'))}</p>
      <p class="bp-q" id="bp-q">${fmt(meta.prompt)}</p>
      <div class="bp-options">${meta.reads.map((r) =>
        `<button type="button" data-read="${r.id}" class="${r.id === currentId ? 'current' : ''}"${r.desc ? ` aria-describedby="bp-d-${r.id}"` : ''}>${esc(r.label)}</button>`).join('')}</div>
      <p class="bp-desc" aria-hidden="true">${descHtml(cur)}</p>
      <div hidden>${meta.reads.map((r) => `<span id="bp-d-${r.id}">${esc(r.desc.replace(/\[(x?\d)\]/g, '$1'))}</span>`).join('')}</div>
      <div class="bp-foot">
        <span class="bp-bar" hidden><i></i></span>
        <span class="bp-hint">${esc(tr('branch.continue', { label: cur.label, ro: josaRo(cur.label) }))} <kbd>Enter</kbd></span>
      </div>`;
  }

  function showPrompt(meta, currentId, zone = false) {
    current = currentId;
    // 먼저 보이게 한 뒤 내용을 채운다: 보이는 영역에 새로 들어온 내용이어야 스크린 리더가 읽는다
    prompt.hidden = false;
    prompt.innerHTML = promptHtml(meta, currentId, zone);
    const desc = prompt.querySelector('.bp-desc');
    const describe = (id) => { desc.innerHTML = descHtml(meta.reads.find((r) => r.id === id)); };
    const focused = () => prompt.querySelector('.bp-options button:focus')?.dataset.read;
    prompt.querySelectorAll('.bp-options button').forEach((b) => {
      b.addEventListener('click', () => onPick(b.dataset.read));
      b.addEventListener('pointerenter', () => describe(b.dataset.read));
      b.addEventListener('pointerleave', () => describe(focused() ?? current));
      b.addEventListener('focus', () => describe(b.dataset.read));
    });
  }

  function hidePrompt() {
    prompt.hidden = true;
    prompt.innerHTML = '';
  }

  // f: 0~1 남은 읽는 시간에 따른 진행도, null이면 선택을 기다리는 중(막대 숨김)
  function setPromptProgress(f) {
    const b = prompt.querySelector('.bp-bar');
    if (!b) return;
    b.hidden = f == null;
    if (f != null) b.firstElementChild.style.width = `${Math.round(f * 1000) / 10}%`;
  }

  return { render, setCurrent, showPrompt, hidePrompt, setPromptProgress, promptHtml, get current() { return current; } };
}
