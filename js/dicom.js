import { ORGANS } from './catalog.js?v=dev';

// DICOM 影像檢視器：讀取健檢中心提供的影像光碟（整個資料夾），依序列分組、可捲動切片、調窗寬窗位，
// 並可把目前切片投影到 3D 人體上。解碼使用 daikon（支援未壓縮、JPEG Baseline / Lossless、JPEG-LS、RLE、JPEG2000）。

const REGION_RULES = [
  { re: /brain|head|skull|mra|tof|cere|willis|腦|頭/i, region: 'head', organs: ['brain', 'headVessels'] },
  { re: /neck|carotid|thyroid|頸/i, region: 'neck', organs: ['headVessels', 'thyroid'] },
  { re: /cardiac|heart|coronary|cta|calcium|ca.?score|心/i, region: 'chest', organs: ['heart', 'coronary'] },
  { re: /chest|lung|thorax|ldct|胸|肺/i, region: 'chest', organs: ['lungs'] },
  { re: /spine|c-?spine|t-?spine|l-?spine|whole.?spine|脊/i, region: 'spine', organs: ['spine'] },
  { re: /abd|liver|pancrea|kidney|mrcp|腹|肝/i, region: 'abdomen', organs: ['liver', 'pancreas', 'kidneys', 'spleen', 'gallbladder'] },
  { re: /pelvi|prostate|bladder|uterus|骨盆|攝護/i, region: 'pelvis', organs: ['prostate', 'bladder', 'uterus'] },
];

export function guessRegion(text) {
  for (const r of REGION_RULES) if (r.re.test(text || '')) return r;
  return { region: 'chest', organs: [] };
}

function orientationOf(dirs) {
  if (!dirs || dirs.length < 6) return 'axial';
  const [a, b, c, d, e, f] = dirs;
  const n = [b * f - c * e, c * d - a * f, a * e - b * d].map(Math.abs);
  const i = n.indexOf(Math.max(...n));
  return ['sagittal', 'coronal', 'axial'][i];
}

const LRU_MAX = 40;

// daikon 的打包檔會在「呼叫當下」檢查 typeof require 來延遲載入子模組，
// 所以每次呼叫 daikon 時暫時提供一個空的 require，呼叫完再移除，避免影響其他程式。
function withDaikon(fn) {
  const had = 'require' in window;
  if (!had) window.require = () => ({});
  try { return fn(window.daikon); } finally { if (!had) delete window.require; }
}

export class DicomViewer {
  constructor(root, { onProject } = {}) {
    this.root = root;
    this.onProject = onProject;
    this.series = [];
    this.current = null;
    this.index = 0;
    this.cache = new Map();
    this.canvas = root.querySelector('#dcm-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.projCanvas = document.createElement('canvas');
    this._bind();
  }

  async ensureLib() {
    if (window.daikon) return;
    // 這個打包檔只透過 module.exports 輸出，而且要看到 require 存在才會掛上子模組，
    // 所以載入期間暫時放一個 module / require 讓它正常初始化，載入後再移除
    const hadModule = 'module' in window, hadRequire = 'require' in window;
    const prev = window.module, prevReq = window.require;
    window.module = { exports: {} };
    if (!hadRequire) window.require = () => ({});
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/daikon@1.2.46/release/current/daikon-min.js';
      s.onload = () => {
        window.daikon = window.daikon || window.module.exports;
        if (hadModule) window.module = prev; else delete window.module;
        if (hadRequire) window.require = prevReq; else delete window.require;
        res();
      };
      s.onerror = () => rej(new Error('無法載入 DICOM 解碼程式庫（需要網路）'));
      document.head.appendChild(s);
    });
  }

  async loadFiles(fileList, onProgress) {
    await this.ensureLib();
    const files = [...fileList].filter((f) => !/dicomdir$/i.test(f.name) && !/\.(jpg|jpeg|png|gif|txt|html?|exe|dll|inf|ini|xml|pdf|js|css|json|ico|bat|cfg|log)$/i.test(f.name) && f.size > 256);
    const groups = new Map();
    let ok = 0, bad = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      try {
        const buf = await f.arrayBuffer();
        const meta = withDaikon((dk) => {
          const img = dk.Series.parseImage(new DataView(buf));
          if (!img || !img.hasPixelData()) return null;
          return {
            uid: img.getSeriesInstanceUID() || img.getSeriesId() || 'unknown',
            desc: img.getSeriesDescription() || img.getImageDescription() || '',
            body: img.getTag(0x0018, 0x0015)?.value?.[0] || '',
            study: img.getTag(0x0008, 0x1030)?.value?.[0] || '',
            modality: img.getModality() || '', number: img.getSeriesNumber() || 0, date: img.getStudyDate?.() || null,
            rows: img.getRows(), cols: img.getCols(), spacing: img.getPixelSpacing() || [1, 1], dirs: img.getImageDirections(),
            pos: img.getImagePosition() || [0, 0, img.getSliceLocation() || 0], num: img.getImageNumber() || 0, frames: img.getNumberOfFrames() || 1,
          };
        });
        if (!meta) { if (!bad) console.warn('DICOM 略過', f.name, window.daikon?.Series?.parserError); bad++; continue; }
        const { uid, desc, body, study } = meta;
        if (!groups.has(uid)) {
          const info = guessRegion(`${desc} ${body} ${study}`);
          groups.set(uid, {
            uid, desc: desc || study || '(未命名序列)', study, body, modality: meta.modality, number: meta.number,
            date: meta.date, rows: meta.rows, cols: meta.cols, spacing: meta.spacing,
            orientation: orientationOf(meta.dirs), region: info.region, organs: info.organs, slices: [],
          });
        }
        groups.get(uid).slices.push({ file: f, num: meta.num, pos: meta.pos, frames: meta.frames });
        ok++;
      } catch (e) {
        if (!bad) console.warn('DICOM 解析失敗', f.name, e);
        bad++;
      }
      if (i % 20 === 0) onProgress?.(i + 1, files.length);
    }
    onProgress?.(files.length, files.length);
    for (const g of groups.values()) {
      const axis = { axial: 2, sagittal: 0, coronal: 1 }[g.orientation];
      g.slices.sort((a, b) => (a.pos[axis] - b.pos[axis]) || (a.num - b.num));
      // 多影格（例如心臟超音波、內視鏡錄影）展開成多個切片
      if (g.slices.length === 1 && g.slices[0].frames > 1) {
        const s = g.slices[0];
        g.slices = Array.from({ length: s.frames }, (_, k) => ({ ...s, frame: k }));
        g.cine = true;
      }
      const ps = g.slices.map((s) => s.pos[axis]);
      g.mid = (Math.min(...ps) + Math.max(...ps)) / 2;
      g.axis = axis;
    }
    this.series = [...this.series, ...groups.values()].sort((a, b) => a.number - b.number);
    this.renderList();
    if (!this.current && this.series.length) this.open(this.series[0]);
    return { ok, bad, series: groups.size };
  }

  renderList() {
    const list = this.root.querySelector('#dcm-series');
    list.innerHTML = '';
    if (!this.series.length) {
      list.innerHTML = '<div class="empty">尚未載入影像</div>';
      return;
    }
    for (const s of this.series) {
      const el = document.createElement('button');
      el.className = 'series-item' + (s === this.current ? ' active' : '');
      el.innerHTML = `<span class="mod">${s.modality || '?'}</span><span class="d">${escapeHtml(s.desc)}</span><span class="n">${s.slices.length} 張 · ${s.orientation}</span>`;
      el.onclick = () => this.open(s);
      list.appendChild(el);
    }
  }

  async open(s) {
    this.current = s;
    this.index = Math.floor(s.slices.length / 2);
    this.wl = null;
    this.renderList();
    const slider = this.root.querySelector('#dcm-slider');
    slider.max = s.slices.length - 1;
    slider.value = this.index;
    await this.draw();
  }

  async _decode(slice) {
    const key = slice.file.name + '|' + slice.file.size + '|' + (slice.frame || 0) + '|' + slice.file.lastModified;
    if (this.cache.has(key)) return this.cache.get(key);
    const buf = await slice.file.arrayBuffer();
    const out = withDaikon((dk) => {
      const img = dk.Series.parseImage(new DataView(buf));
      if (img.isCompressed()) img.decompress();
      const frames = img.getNumberOfFrames() || 1;
      const data = frames > 1 ? img.getInterpretedData(false, false, slice.frame || 0) : img.getInterpretedData(false, false);
      return {
        data, rows: img.getRows(), cols: img.getCols(), spp: img.getNumberOfSamplesPerPixel(),
        invert: /MONOCHROME1/i.test(img.getPhotometricInterpretation() || ''),
        wc: [].concat(img.getWindowCenter() ?? [])[0], ww: [].concat(img.getWindowWidth() ?? [])[0],
      };
    });
    if (out.spp === 1) {
      const data = out.data;
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < data.length; i += 7) { const v = data[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      out.min = mn; out.max = mx;
    }
    this.cache.set(key, out);
    if (this.cache.size > LRU_MAX) this.cache.delete(this.cache.keys().next().value);
    return out;
  }

  async draw() {
    const s = this.current;
    if (!s) return;
    const slice = s.slices[this.index];
    let d;
    try { d = await this._decode(slice); } catch (e) {
      this._msg(`這張影像無法解碼：${e.message || e}`);
      return;
    }
    if (!this.wl) {
      const ww = d.ww && d.ww > 1 ? d.ww : (d.max - d.min) || 1;
      const wc = d.wc != null && d.ww > 1 ? d.wc : (d.max + d.min) / 2;
      this.wl = { wc, ww };
    }
    const { rows, cols } = d;
    this.canvas.width = cols;
    this.canvas.height = rows;
    const id = this.ctx.createImageData(cols, rows);
    const px = id.data;
    const lo = this.wl.wc - this.wl.ww / 2;
    const scale = 255 / this.wl.ww;
    const inv = d.invert !== !!this.invert;
    if (d.spp === 3) {
      for (let i = 0, j = 0; i < rows * cols; i++, j += 3) { px[i * 4] = d.data[j]; px[i * 4 + 1] = d.data[j + 1]; px[i * 4 + 2] = d.data[j + 2]; px[i * 4 + 3] = 255; }
    } else {
      for (let i = 0; i < rows * cols; i++) {
        let v = (d.data[i] - lo) * scale;
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        if (inv) v = 255 - v;
        px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v;
        px[i * 4 + 3] = 255;
      }
    }
    this.ctx.putImageData(id, 0, 0);
    this.root.querySelector('#dcm-info').innerHTML =
      `<b>${escapeHtml(s.desc)}</b><br>${s.modality} · ${s.orientation} · ${this.index + 1} / ${s.slices.length}<br>WL ${Math.round(this.wl.wc)} / WW ${Math.round(this.wl.ww)}` +
      (s.organs.length ? `<br>對應器官：${s.organs.map((o) => ORGANS[o]?.name || o).join('、')}` : '');
    this.root.querySelector('#dcm-slider').value = this.index;
    if (this.projecting) this.project();
  }

  project() {
    const s = this.current;
    if (!s) return;
    const c = this.projCanvas;
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    c.getContext('2d').drawImage(this.canvas, 0, 0);
    const sp = (s.spacing || [1, 1]).map((v) => +v || 1);
    const slice = s.slices[this.index];
    let offset = (slice.pos[s.axis] - s.mid) / 1000;
    if (s.orientation === 'coronal') offset = -offset;
    this.onProject?.(c, {
      region: s.region, orientation: s.orientation, offset,
      widthM: Math.min(0.6, (s.cols * sp[1]) / 1000), heightM: Math.min(1.2, (s.rows * sp[0]) / 1000), organs: s.organs,
    });
  }

  _msg(t) {
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.root.querySelector('#dcm-info').textContent = t;
  }

  step(n) {
    if (!this.current) return;
    this.index = Math.max(0, Math.min(this.current.slices.length - 1, this.index + n));
    this.draw();
  }

  _bind() {
    const r = this.root;
    r.querySelector('#dcm-slider').addEventListener('input', (e) => { this.index = +e.target.value; this.draw(); });
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.step(e.deltaY > 0 ? 1 : -1); }, { passive: false });
    let drag = null;
    this.canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, wl: { ...this.wl } }; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!drag || !this.wl) return;
      this.wl.ww = Math.max(1, drag.wl.ww + (e.clientX - drag.x) * (drag.wl.ww / 200));
      this.wl.wc = drag.wl.wc + (e.clientY - drag.y) * (drag.wl.ww / 300);
      cancelAnimationFrame(this._raf);
      this._raf = requestAnimationFrame(() => this.draw());
    });
    this.canvas.addEventListener('pointerup', () => { drag = null; });
    r.querySelector('#dcm-invert').onclick = () => { this.invert = !this.invert; this.draw(); };
    r.querySelector('#dcm-reset').onclick = () => { this.wl = null; this.draw(); };
    r.querySelector('#dcm-play').onclick = (e) => {
      if (this._play) { clearInterval(this._play); this._play = null; e.target.textContent = '▶ 播放'; return; }
      e.target.textContent = '⏸ 暫停';
      this._play = setInterval(() => {
        if (!this.current) return;
        this.index = (this.index + 1) % this.current.slices.length;
        this.draw();
      }, 80);
    };
    r.querySelector('#dcm-project').onclick = (e) => {
      this.projecting = !this.projecting;
      e.target.classList.toggle('on', this.projecting);
      if (this.projecting) this.project(); else this.onProject?.(null);
    };
    r.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = () => { const [wc, ww] = b.dataset.preset.split(',').map(Number); this.wl = { wc, ww }; this.draw(); };
    });
    window.addEventListener('keydown', (e) => {
      if (r.hidden || r.closest('[hidden]')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') this.step(1);
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') this.step(-1);
    });
  }
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
