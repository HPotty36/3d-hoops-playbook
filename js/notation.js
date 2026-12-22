// 코트 바닥에 그리는 전술판 표기: 컷(실선+화살표), 드리블(지그재그), 패스(점선), 스크린(T자), 슛(점선)
import * as THREE from 'three';
import { BASKET } from './engine.js';

// Tailwind: white / amber-300 / orange-400 / cyan-300 / rose-400
const COLORS = {
  cut: 0xffffff, dribble: 0xfcd34d, pass: 0xfb923c, handoff: 0xfb923c,
  screen: 0x67e8f9, screenMark: 0x67e8f9, shot: 0xfb7185,
};
const W = 0.3;          // 선 두께(ft)
const Y = 0.055;
const MIN_MOVE = 2.5;   // 이보다 짧은 컷·드리블은 그리지 않는다 (ft)

const sub = (a, b) => ({ x: a.x - b.x, z: a.z - b.z });
const len = (a) => Math.hypot(a.x, a.z);
const unit = (a) => { const l = len(a) || 1; return { x: a.x / l, z: a.z / l }; };

function resample(pts, step) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const L = len(sub(b, a));
    let d = step - carry;
    while (d <= L) {
      out.push({ x: a.x + ((b.x - a.x) * d) / L, z: a.z + ((b.z - a.z) * d) / L });
      d += step;
    }
    carry = L - (d - step);
  }
  const last = pts[pts.length - 1];
  if (len(sub(out[out.length - 1], last)) > 1e-3) out.push(last);
  return out;
}

function pathLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += len(sub(pts[i], pts[i - 1]));
  return L;
}

// 경로 앞/뒤를 잘라낸다 (화살촉·선수 링과 겹치지 않도록)
function trim(pts, start, end) {
  const r = resample(pts, 0.2);
  const L = pathLength(r);
  if (L <= start + end + 0.4) return r.length > 1 ? [r[0], r[r.length - 1]] : r;
  const out = [];
  let acc = 0;
  for (let i = 0; i < r.length; i++) {
    if (i > 0) acc += len(sub(r[i], r[i - 1]));
    if (acc >= start && acc <= L - end) out.push(r[i]);
  }
  return out.length > 1 ? out : [r[0], r[r.length - 1]];
}

function dashes(pts, dash, gap) {
  const r = resample(pts, 0.15);
  const out = [];
  let cur = [], acc = 0, on = true, lim = dash;
  for (let i = 0; i < r.length; i++) {
    if (i > 0) acc += len(sub(r[i], r[i - 1]));
    if (on) cur.push(r[i]);
    if (acc >= lim) {
      if (on && cur.length > 1) out.push(cur);
      cur = on ? [] : [r[i]];
      on = !on;
      acc = 0;
      lim = on ? dash : gap;
    }
  }
  if (on && cur.length > 1) out.push(cur);
  return out;
}

function zigzag(pts, amp, wave, tail) {
  const r = resample(pts, wave / 2);
  const L = pathLength(r);
  const out = [];
  let acc = 0;
  for (let i = 0; i < r.length; i++) {
    if (i > 0) acc += len(sub(r[i], r[i - 1]));
    const a = r[Math.max(0, i - 1)], b = r[Math.min(r.length - 1, i + 1)];
    const d = unit(sub(b, a));
    const s = i === 0 || acc > L - tail ? 0 : i % 2 ? amp : -amp;
    out.push({ x: r[i].x - d.z * s, z: r[i].z + d.x * s });
  }
  return out;
}

class Builder {
  constructor() { this.pos = []; this.idx = []; }
  strip(pts, w) {
    const n = pts.length;
    if (n < 2) return;
    const base = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      const d = unit(sub(b, a));
      const nx = -d.z * (w / 2), nz = d.x * (w / 2);
      this.pos.push(pts[i].x + nx, Y, pts[i].z + nz, pts[i].x - nx, Y, pts[i].z - nz);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      this.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  tri(a, b, c) {
    const base = this.pos.length / 3;
    this.pos.push(a.x, Y, a.z, b.x, Y, b.z, c.x, Y, c.z);
    this.idx.push(base, base + 1, base + 2);
  }
  arrow(tip, dir, grow = 0) {
    const L = 1.35 + grow, H = 0.72 + grow / 2;
    const b = { x: tip.x - dir.x * L, z: tip.z - dir.z * L };
    this.tri({ x: tip.x + dir.x * grow * 0.5, z: tip.z + dir.z * grow * 0.5 },
      { x: b.x - dir.z * H, z: b.z + dir.x * H }, { x: b.x + dir.z * H, z: b.z - dir.x * H });
  }
  bar(center, dir, length, thick) {
    const p = { x: -dir.z, z: dir.x };
    const a = { x: center.x + p.x * length / 2, z: center.z + p.z * length / 2 };
    const b = { x: center.x - p.x * length / 2, z: center.z - p.z * length / 2 };
    this.strip([a, b], thick);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setIndex(this.idx);
    return g;
  }
}

function buildNote(note, grow) {
  const B = new Builder();
  const w = W + grow;
  const k = note.kind;
  if (k === 'screenMark') {
    const face = note.face || { x: note.at.x, z: note.at.z - 1 };
    const d = unit(sub(face, note.at));
    B.bar({ x: note.at.x + d.x * 1.25, z: note.at.z + d.z * 1.25 }, d, 3.1 + grow, 0.42 + grow);
    return B.geometry();
  }
  if (k === 'shot') {
    const p = trim(note.pts, 1.3, 1.2);
    dashes(p, 0.35, 0.4).forEach((d) => B.strip(d, w * 0.9));
    const ring = [];
    for (let i = 0; i <= 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      ring.push({ x: BASKET.x + Math.cos(a) * 1.1, z: BASKET.z + Math.sin(a) * 1.1 });
    }
    B.strip(ring, w);
    return B.geometry();
  }
  if (k === 'handoff') {
    // 핸드오프: 건네주는 자리에 짧은 두 줄 (작전판에서 쓰는 표기). 두 선수가 붙어 있어 화살표는 그릴 자리가 없다
    const a = note.pts[0], b = note.pts[note.pts.length - 1], d = unit(sub(b, a));
    for (const s of [-0.38, 0.38]) B.bar({ x: (a.x + b.x) / 2 + d.x * s, z: (a.z + b.z) / 2 + d.z * s }, d, 1.9 + grow, w);
    return B.geometry();
  }
  const isPass = k === 'pass';
  const startTrim = isPass ? 1.3 : 0.2;
  const endTrim = k === 'screen' ? 0.15 : isPass ? 1.5 : 1.25;
  const p = trim(note.pts, startTrim, endTrim);
  const end = p[p.length - 1];
  const prev = p[Math.max(0, p.length - 4)];
  let dir = unit(sub(end, prev));
  if (isPass) dashes(p, 0.85, 0.55).forEach((d) => B.strip(d, w));
  else if (k === 'dribble') B.strip(zigzag(p, 0.42, 1.0, 1.4), w);
  else B.strip(p, w);

  if (k === 'screen') {
    if (note.face) dir = unit(sub(note.face, end));
    B.bar({ x: end.x + dir.x * 0.6, z: end.z + dir.z * 0.6 }, dir, 3.1 + grow, 0.42 + grow);
  } else {
    const tip = { x: end.x + dir.x * 1.2, z: end.z + dir.z * 1.2 };
    B.arrow(tip, dir, grow);
  }
  return B.geometry();
}

// 존 모양 선: 존 수비수를 표의 순서대로 잇는 닫힌 고리. 바닥 바로 위, 전술판 표기보다 아래에 그린다
const ZONE_W = 0.4, ZONE_Y = 0.045, ZONE_MAX = 5;

export class Notation {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.steps = [];
    this.visible = true;
    this.cur = -1;
    this.fade = 0;   // 현재 단계 표기가 나타난 뒤 흐른 실제 시간(초)
    // 매 프레임 같은 버퍼를 고쳐 쓴다(선수 다섯까지)
    const g = new THREE.BufferGeometry();
    this.zonePos = new Float32Array(ZONE_MAX * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.zonePos, 3));
    this.zone = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color: 0x3a6fd8, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    }));
    this.zone.renderOrder = 4;
    this.zone.frustumCulled = false;
    this.zone.visible = false;
    this.zoneN = 0;
    scene.add(this.zone);
  }

  // positions: { [수비 id]: {x, z} } 또는 null(숨김), outline: 잇는 순서
  updateZone(positions, outline) {
    if (!positions || !outline || outline.length < 3) { this.zone.visible = false; return; }
    const n = outline.length;
    if (n !== this.zoneN) {
      const idx = [];
      for (let i = 0; i < n; i++) {
        const a = i * 2, b = ((i + 1) % n) * 2;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
      this.zone.geometry.setIndex(idx);
      this.zoneN = n;
    }
    for (let i = 0; i < n; i++) {
      const p = positions[outline[i]], q = positions[outline[(i + n - 1) % n]], r = positions[outline[(i + 1) % n]];
      const d0 = unit(sub(p, q)), d1 = unit(sub(r, p));
      // 모서리는 두 변의 법선 평균 방향으로 벌린다(마이터). 아주 뾰족한 모서리는 두 배까지만
      const m = unit({ x: -d0.z - d1.z, z: d0.x + d1.x });
      const k = Math.min(2, 1 / Math.max(0.5, m.x * -d0.z + m.z * d0.x)) * (ZONE_W / 2);
      const o = i * 6;
      this.zonePos[o] = p.x + m.x * k; this.zonePos[o + 1] = ZONE_Y; this.zonePos[o + 2] = p.z + m.z * k;
      this.zonePos[o + 3] = p.x - m.x * k; this.zonePos[o + 4] = ZONE_Y; this.zonePos[o + 5] = p.z - m.z * k;
    }
    this.zone.geometry.attributes.position.needsUpdate = true;
    this.zone.visible = true;
  }

  build(cp) {
    for (const s of this.steps) for (const m of s.meshes) { m.geometry.dispose(); m.material.dispose(); }
    this.group.clear();
    this.cur = -1;
    this.steps = cp.notes.map((list) => {
      const meshes = [];
      for (const note of list) {
        // 제자리걸음 같은 짧은 이동은 화살촉만 발밑에 남으므로 그리지 않는다
        if ((note.kind === 'cut' || note.kind === 'dribble') && pathLength(note.pts) < MIN_MOVE) continue;
        const outline = new THREE.Mesh(buildNote(note, 0.22),
          new THREE.MeshBasicMaterial({ color: 0x05070a, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
        outline.renderOrder = 5;
        outline.userData.base = 0.45;
        const line = new THREE.Mesh(buildNote(note, 0),
          new THREE.MeshBasicMaterial({ color: COLORS[note.kind], transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
        line.renderOrder = 6;
        line.userData.base = 1;
        meshes.push(outline, line);
        this.group.add(outline, line);
      }
      return { meshes };
    });
  }

  // 타임라인이 멈춘 '읽는 시간'에도 자연스럽게 나타나도록 실제 시간(dt)으로 페이드한다
  update(t, cp, dt = 1 / 60) {
    this.group.visible = this.visible;
    if (!this.visible) return;
    const cur = cp.stepIndexAt(Math.max(0, t));
    if (cur !== this.cur) { this.cur = cur; this.fade = 0; } else this.fade += dt;
    this.steps.forEach((s, k) => {
      // 바로 앞 단계만 흐린 자국으로 남긴다. 더 오래된 것까지 남기면 바닥이 지저분해져 지금 동선이 묻힌다
      let a = 0;
      if (k === cur - 1) a = 0.22;
      else if (k === cur) a = Math.min(1, 0.15 + this.fade / 0.35);
      for (const m of s.meshes) {
        const past = k < cur && m.userData.base < 1;   // 흐린 자국에는 어두운 테두리를 두르지 않는다
        m.material.opacity = past ? 0 : a * m.userData.base;
        m.visible = m.material.opacity > 0.01;
      }
    });
  }
}
