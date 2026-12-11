/**
 * In-browser paint editor for approved creators.
 * Colours + a layered livery (decal library, your own PNG decals, or a full
 * 512×512 livery painted on the UV template), previewed live on the 3D car,
 * then submitted to the approval queue with a name and suggested price.
 */
import { api, uploadLivery } from '../net/supa';
import { LIVERY_TEMPLATE, type Renderer } from './renderer';
import { esc } from './online';

type Panel = 'left' | 'right' | 'bonnet' | 'roof' | 'sides';
type Kind = 'stripe' | 'number' | 'flames' | 'checker' | 'star' | 'bolt' | 'text' | 'image' | 'full';
interface Layer { kind: Kind; panel: Panel; x: number; y: number; scale: number; rot: number; color: string; text?: string; img?: HTMLImageElement }

const LIB: { kind: Kind; label: string; panel: Panel; text?: string }[] = [
  { kind: 'stripe', label: 'Racing stripes', panel: 'bonnet' },
  { kind: 'number', label: 'Number roundel', panel: 'sides', text: '27' },
  { kind: 'flames', label: 'Flames', panel: 'sides' },
  { kind: 'checker', label: 'Checker band', panel: 'sides' },
  { kind: 'star', label: 'Star', panel: 'roof' },
  { kind: 'bolt', label: 'Lightning', panel: 'sides' },
  { kind: 'text', label: 'Text', panel: 'sides', text: 'KERBDLE' },
];

export class PaintEditor {
  private canvas = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private layers: Layer[] = [];
  private sel = -1;
  private colors = { body: '#2f7fe0', roof: '#f3f1ec', stripe: '#f3f1ec' };
  private guide = true;
  readonly el: HTMLElement;

  constructor(parent: HTMLElement, private renderer: Renderer, private onClose: () => void, private toast: (m: string, k?: 'good' | 'bad' | 'info') => void) {
    this.canvas.width = this.canvas.height = 512;
    this.g = this.canvas.getContext('2d')!;
    this.el = document.createElement('div');
    this.el.className = 'garage editor hidden';
    parent.appendChild(this.el);
    this.el.addEventListener('click', (e) => this.click(e.target as HTMLElement));
    this.el.addEventListener('input', (e) => this.input(e.target as HTMLInputElement));
  }

  open() {
    this.el.classList.remove('hidden');
    this.render();
    this.renderer.setPaint({ ...this.colors, livery: null });
    this.renderer.setLivery(this.canvas);
    this.draw();
  }
  close() { this.el.classList.add('hidden'); this.onClose(); }

  private render() {
    const L = this.layers[this.sel];
    const range = (k: string, min: number, max: number, step: number, v: number) => `<input type="range" data-l="${k}" min="${min}" max="${max}" step="${step}" value="${v}">`;
    this.el.innerHTML = `<div class="garage-panel wide">
      <div class="sheet-head"><h2>Paint editor</h2><button class="icon-btn" data-e="close" aria-label="Close"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="ed-cols">
        <div>
          <div class="eyebrow">Colours</div>
          <label class="row">Body <input type="color" data-c="body" value="${this.colors.body}"></label>
          <label class="row">Roof + spoiler <input type="color" data-c="roof" value="${this.colors.roof}"></label>
          <label class="row">Stripes <input type="color" data-c="stripe" value="${this.colors.stripe}"></label>
          <div class="eyebrow" style="margin-top:12px">Add decal</div>
          <div class="chips">${LIB.map((d, i) => `<button class="mini" data-e="add" data-i="${i}">${d.label}</button>`).join('')}
            <label class="mini file">Your PNG<input type="file" accept="image/png" data-e="upload-decal" hidden></label></div>
          <div class="eyebrow" style="margin-top:12px">Layers</div>
          <div class="layers">${this.layers.map((l, i) => `<button class="layer ${i === this.sel ? 'on' : ''}" data-e="sel" data-i="${i}">${i + 1}. ${esc(l.kind === 'full' ? 'Full livery' : l.kind)} · ${l.panel}</button>`).join('') || '<p class="note">No layers yet.</p>'}</div>
          ${L ? `<div class="layer-edit">
            ${L.kind !== 'full' ? `<label class="row">Panel <select data-l="panel">${(['sides', 'left', 'right', 'bonnet', 'roof'] as Panel[]).map((p) => `<option ${p === L.panel ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
            <label class="row">Across ${range('x', 0, 1, 0.01, L.x)}</label>
            <label class="row">Up/down ${range('y', 0, 1, 0.01, L.y)}</label>
            <label class="row">Size ${range('scale', 0.1, 2.5, 0.01, L.scale)}</label>
            <label class="row">Rotate ${range('rot', -180, 180, 1, L.rot)}</label>
            ${L.kind !== 'image' ? `<label class="row">Colour <input type="color" data-l="color" value="${L.color}"></label>` : ''}
            ${L.text != null ? `<label class="row">Text <input data-l="text" maxlength="12" value="${esc(L.text)}"></label>` : ''}` : ''}
            <div class="btn-row"><button class="btn small" data-e="up">Move up</button><button class="btn small" data-e="del">Delete layer</button></div>
          </div>` : ''}
        </div>
        <div>
          <div class="eyebrow">Livery (512 × 512)</div>
          <div class="liv-wrap" id="liv-wrap"></div>
          <label class="row"><span>Show template guide</span><input type="checkbox" data-e="guide" ${this.guide ? 'checked' : ''}></label>
          <div class="btn-row"><button class="btn small" data-e="template">Download UV template</button><label class="btn small file">Upload full livery<input type="file" accept="image/png" data-e="upload-full" hidden></label></div>
          <div class="eyebrow" style="margin-top:12px">Submit for review</div>
          <div class="form-col"><input id="pe-name" maxlength="40" placeholder="Paint name"><label class="row">Suggested price (coins) <input id="pe-price" type="number" min="0" max="5000" step="10" value="300"></label>
          <button class="btn primary" data-e="submit">Submit design</button></div>
          <p class="note">Every design is reviewed before it appears in the shop. Decal PNGs up to 256 KB; the full livery must be a 512 × 512 PNG.</p>
        </div>
      </div></div>`;
    const wrap = this.el.querySelector('#liv-wrap')!;
    this.preview.width = this.preview.height = 512;
    wrap.appendChild(this.preview);
    this.drawPreview();
  }
  private preview = document.createElement('canvas');

  private click(t: HTMLElement) {
    const b = t.closest('[data-e]') as HTMLElement | null;
    if (!b) return;
    const e = b.dataset.e!;
    if (e === 'close') this.close();
    if (e === 'add') {
      const d = LIB[Number(b.dataset.i)];
      this.layers.push({ kind: d.kind, panel: d.panel, x: 0.5, y: 0.5, scale: d.kind === 'stripe' ? 1 : 0.8, rot: 0, color: d.kind === 'flames' ? '#ff5a1f' : '#f3f1ec', text: d.text });
      this.sel = this.layers.length - 1; this.render(); this.draw();
    }
    if (e === 'sel') { this.sel = Number(b.dataset.i); this.render(); }
    if (e === 'del' && this.sel >= 0) { this.layers.splice(this.sel, 1); this.sel = Math.min(this.sel, this.layers.length - 1); this.render(); this.draw(); }
    if (e === 'up' && this.sel > 0) { const [l] = this.layers.splice(this.sel, 1); this.layers.splice(this.sel - 1, 0, l); this.sel--; this.render(); this.draw(); }
    if (e === 'template') this.downloadTemplate();
    if (e === 'submit') void this.submit();
  }

  private input(t: HTMLInputElement) {
    const c = t.dataset.c as keyof typeof this.colors | undefined;
    if (c) { this.colors[c] = t.value; this.renderer.setPaint({ ...this.colors, livery: null }); this.renderer.setLivery(this.canvas); this.draw(); return; }
    if (t.dataset.e === 'guide') { this.guide = t.checked; this.drawPreview(); return; }
    if (t.dataset.e === 'upload-decal' || t.dataset.e === 'upload-full') { void this.upload(t); return; }
    const k = t.dataset.l;
    const L = this.layers[this.sel];
    if (!k || !L) return;
    if (k === 'panel') { L.panel = t.value as Panel; this.render(); }
    else if (k === 'color' || k === 'text') (L as unknown as Record<string, string>)[k] = t.value;
    else (L as unknown as Record<string, number>)[k] = Number(t.value);
    this.draw();
  }

  private async upload(t: HTMLInputElement) {
    const f = t.files?.[0];
    if (!f) return;
    const full = t.dataset.e === 'upload-full';
    if (f.type !== 'image/png') { this.toast('PNG files only', 'bad'); return; }
    if (!full && f.size > 256 * 1024) { this.toast('Decals must be 256 KB or smaller', 'bad'); return; }
    const img = new Image();
    img.src = URL.createObjectURL(f);
    await img.decode();
    if (full && (img.width !== 512 || img.height !== 512)) { this.toast('The full livery must be 512 × 512', 'bad'); return; }
    if (full) this.layers = [{ kind: 'full', panel: 'sides', x: 0.5, y: 0.5, scale: 1, rot: 0, color: '#fff', img }];
    else this.layers.push({ kind: 'image', panel: 'sides', x: 0.5, y: 0.5, scale: 0.6, rot: 0, color: '#fff', img });
    this.sel = this.layers.length - 1;
    this.render(); this.draw();
  }

  /** paint every layer into the 512×512 livery */
  private draw() {
    const g = this.g;
    g.clearRect(0, 0, 512, 512);
    for (const L of this.layers) {
      if (L.kind === 'full') { g.drawImage(L.img!, 0, 0, 512, 512); continue; }
      const panels: ('left' | 'right' | 'bonnet' | 'roof')[] = L.panel === 'sides' ? ['left', 'right'] : [L.panel];
      for (const p of panels) {
        const r = LIVERY_TEMPLATE[p];
        const mirror = p === 'right' && L.panel === 'sides';
        g.save();
        g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
        const cx = r.x + (mirror ? 1 - L.x : L.x) * r.w, cy = r.y + (1 - L.y) * r.h;
        g.translate(cx, cy);
        g.rotate(((mirror ? -L.rot : L.rot) * Math.PI) / 180);
        const s = L.scale * r.h;
        if (mirror && L.kind !== 'text' && L.kind !== 'number') g.scale(-1, 1);
        drawDecal(g, L, s, r);
        g.restore();
      }
    }
    this.renderer.liveryChanged();
    this.drawPreview();
  }

  private drawPreview() {
    const g = this.preview.getContext('2d')!;
    g.fillStyle = '#2a3038'; g.fillRect(0, 0, 512, 512);
    for (const [k, r] of Object.entries(LIVERY_TEMPLATE)) {
      g.fillStyle = k === 'roof' ? this.colors.roof : this.colors.body;
      g.fillRect(r.x, r.y, r.w, r.h);
    }
    g.drawImage(this.canvas, 0, 0);
    if (this.guide) drawGuide(g);
  }

  private downloadTemplate() {
    const c = document.createElement('canvas'); c.width = c.height = 512;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 512, 512);
    drawGuide(g, true);
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = 'kerbdle-livery-template.png'; a.click();
  }

  private async submit() {
    const name = (this.el.querySelector('#pe-name') as HTMLInputElement).value.trim();
    const price = Number((this.el.querySelector('#pe-price') as HTMLInputElement).value) || 0;
    if (name.length < 2) { this.toast('Give your paint a name', 'info'); return; }
    try {
      let url: string | null = null;
      if (this.layers.length) {
        const blob = await new Promise<Blob>((res, rej) => this.canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not export the livery'))), 'image/png'));
        if (blob.size > 512 * 1024) throw new Error('The livery is over 512 KB. Use fewer or smaller decals.');
        url = await uploadLivery(blob);
      }
      await api.submitPaint(name, this.colors, url, price);
      this.toast('Submitted. You’ll see it in the shop once it’s approved.', 'good');
    } catch (e) { this.toast((e as Error).message, 'bad'); }
  }
}

function drawDecal(g: CanvasRenderingContext2D, L: Layer, s: number, r: { w: number; h: number }) {
  g.fillStyle = L.color; g.strokeStyle = L.color;
  switch (L.kind) {
    case 'stripe': { const w = s * 0.18; g.fillRect(-w * 1.6, -r.h, w, r.h * 2); g.fillRect(w * 0.6, -r.h, w, r.h * 2); break; }
    case 'number': {
      g.fillStyle = '#f3f1ec'; g.beginPath(); g.arc(0, 0, s * 0.42, 0, Math.PI * 2); g.fill();
      g.fillStyle = L.color === '#f3f1ec' ? '#11161c' : L.color; g.font = `700 ${s * 0.48}px "Space Grotesk", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(L.text ?? '1', 0, s * 0.03); break;
    }
    case 'flames': {
      for (let i = 0; i < 5; i++) {
        const y = (i - 2) * s * 0.16;
        g.beginPath(); g.moveTo(-s * 1.4, y - s * 0.08);
        g.quadraticCurveTo(-s * 0.2, y - s * 0.22, s * (0.6 + 0.25 * Math.sin(i * 2)), y);
        g.quadraticCurveTo(-s * 0.2, y + s * 0.1, -s * 1.4, y + s * 0.08); g.fill();
      }
      break;
    }
    case 'checker': { const q = s * 0.2; for (let i = -8; i < 8; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === 0) g.fillRect(i * q, (j - 1) * q, q, q); break; }
    case 'star': { g.beginPath(); for (let i = 0; i < 10; i++) { const a = (i * Math.PI) / 5 - Math.PI / 2, rr = i % 2 ? s * 0.2 : s * 0.48; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } g.closePath(); g.fill(); break; }
    case 'bolt': { g.beginPath(); g.moveTo(-s * 0.9, -s * 0.2); g.lineTo(s * 0.1, -s * 0.2); g.lineTo(-s * 0.1, -s * 0.02); g.lineTo(s * 0.9, -s * 0.05); g.lineTo(-s * 0.2, s * 0.25); g.lineTo(0, s * 0.06); g.lineTo(-s * 0.9, s * 0.06); g.closePath(); g.fill(); break; }
    case 'text': g.font = `700 ${s * 0.55}px "Space Grotesk", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(L.text ?? '', 0, 0); break;
    case 'image': { const im = L.img!; const k = (s * 1.2) / Math.max(im.width, im.height); g.drawImage(im, (-im.width * k) / 2, (-im.height * k) / 2, im.width * k, im.height * k); break; }
  }
}

function drawGuide(g: CanvasRenderingContext2D, solid = false) {
  g.save();
  g.strokeStyle = solid ? '#2f7fe0' : 'rgba(255,255,255,.55)';
  g.fillStyle = solid ? '#2f7fe0' : 'rgba(255,255,255,.7)';
  g.setLineDash([6, 5]); g.lineWidth = 2;
  g.font = '600 12px sans-serif';
  const T = LIVERY_TEMPLATE;
  const label: Record<string, string> = { left: 'LEFT SIDE   ← front                     rear →', right: 'RIGHT SIDE   ← rear                     front →', bonnet: 'BONNET (front at top)', roof: 'ROOF (front at top)' };
  for (const [k, r] of Object.entries(T)) {
    g.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
    g.fillText(label[k], r.x + 8, r.y + 16);
  }
  // wheel arches on the side panels, so creators can avoid them
  for (const k of ['left', 'right'] as const) {
    const r = T[k];
    for (const f of [0.17, 0.8]) { const x = r.x + (k === 'left' ? f : 1 - f) * r.w; g.beginPath(); g.arc(x, r.y + r.h, r.h * 0.42, Math.PI, 0); g.stroke(); }
  }
  g.restore();
}
