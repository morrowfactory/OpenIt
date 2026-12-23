import { palletBatches } from './export.js?v=pallet-3';

const types = {
  roof: ['超出限高', '#8053d7', '超过当前含托限高或柜门净高。提高限高或叠托前，需复核整托尺寸与承重。'],
  floor: ['托间及柜边', '#d28113', '这部分在落地托盘之外，包含托间净距和柜边余宽。新增整托需同时满足净距和进叉要求。'],
  door: ['柜门余段', '#008c9d', '最后一托至柜门的连续空段。补装需核对托盘尺寸、净距、库存和载重。'],
  top: ['箱顶余高', '#d84e7a', '从箱顶到本托可用上限的余高。加箱还要满足底面完整支撑、层数和承重限制。'],
  edge: ['托面空隙', '#4974d8', '托面上未被箱底覆盖的部分，包含留边和零散余隙。补装需在同一托内满足尺寸和留边。'],
  supplement: ['整托限高上方余隙', '#117693', '扣除已补装箱后的整托限高上方空间。补箱还须满足支撑、层数、承重和操作净空要求。'],
  reserve: ['柜顶预留', '#8053d7', '为柜内补装保留的顶部净空，不能计作可补装空间。'],
};
const EPS = 1e-6;
const mm = value => +value.toFixed(3);
const amount = n => n > 0 && n < .01 ? '不足 0.01' : n.toFixed(2);
const cubic = v => amount(v / 1e9) + ' m³';
const area = v => amount(v / 1e6) + ' m²';
const percent = (n, d) => d > 0 ? (100 * n / d).toFixed(1) + '%' : '—';
const footprint = ({ x, y, lengthMm: l, widthMm: w }) => ({ x, y, l, w });

// Full support is checked before rendering. Paint the highest surfaces first,
// subtracting their footprint so shifted upper cartons cannot be counted twice.
function surfaces(bounds, blocks, base, emit) {
  let free = [bounds];
  for (const b of blocks.sort((a, b) => b.top - a.top || a.x - b.x || a.y - b.y)) {
    if (!free.length) break;
    const next = [];
    for (const r of free) {
      const x = Math.max(r.x, b.x), y = Math.max(r.y, b.y);
      const endX = Math.min(r.x + r.l, b.x + b.l), endY = Math.min(r.y + r.w, b.y + b.w);
      if (endX - x <= EPS || endY - y <= EPS) { next.push(r); continue; }
      emit({ x, y, l: endX - x, w: endY - y }, b.top);
      if (x - r.x > EPS) next.push({ ...r, l: x - r.x });
      if (r.x + r.l - endX > EPS) next.push({ ...r, x: endX, l: r.x + r.l - endX });
      if (y - r.y > EPS) next.push({ x, y: r.y, l: endX - x, w: y - r.y });
      if (r.y + r.w - endY > EPS) next.push({ x, y: endY, l: endX - x, w: r.y + r.w - endY });
    }
    free = next;
  }
  for (const r of free) emit(r, base);
}

export function measurePalletSpace(input, result, onlyContainer = null) {
  if (input?.mode !== 'pallet' || !result?.audit?.valid || !result.operations?.valid || !result.loadingSteps?.length) return;
  const { container: c, pallet: p } = input;
  const decks = new Map(result.palletPlacements.map(d => [d.id, d]));
  const cabinets = palletBatches(result), regions = [], volumes = Object.fromEntries(Object.keys(types).map(k => [k, 0]));
  const topOff = p.topOff?.enabled;
  const count = onlyContainer == null ? c.quantity ?? 1 : 1;
  const cabinetArea = c.l * c.w * count, cabinetVolume = cabinetArea * c.h;
  let baseCargo = 0, topOffCargo = 0, baseCount = 0, topOffCount = 0, planned = 0;
  let boards = 0, floorArea = 0, firstArea = 0, deckArea = 0, capacity = 0;
  if (onlyContainer != null) for (const ci of cabinets.keys()) if (ci !== onlyContainer) cabinets.delete(ci);
  for (const [containerIndex, batches] of cabinets) {
    const list = batches.map(s => decks.get(s.palletId));
    const sequence = new Map(batches.map(s => [s.palletId, s]));
    function add(kind, rect, z, limit, d) {
      const { x, y, l, w } = rect, h = limit - z;
      if (Math.min(l, w, h) <= EPS) return;
      volumes[kind] += l * w * h;
      const [title, color, note] = types[kind];
      const step = d ? ' · 第 ' + sequence.get(d.id).palletNumber + ' 托' : '';
      const label = `柜 ${containerIndex + 1}${step} · ${title}`;
      const detail = `${mm(l)} × ${mm(w)} × ${mm(h)} mm。 ${note}`;
      regions.push({ kind, label, color, detail, containerIndex, x, y, z, l, w, h });
    }
    const bottom = list.filter(d => d.z <= EPS);
    const end = bottom.reduce((max, d) => Math.max(max, d.x + d.lengthMm), 0);
    add('door', { x: end, y: 0, l: c.l - end, w: c.w }, 0, c.h);
    surfaces({ x: 0, y: 0, l: end, w: c.w }, bottom.map(d => ({ ...footprint(d), top: c.h })), 0,
      (r, z) => add('floor', r, z, c.h));
    // Only aligned two-tier stacks pass validation. The upper deck caps the lower one.
    const uppers = list.filter(d => d.z > EPS);
    for (const d of list) {
      const upper = d.z <= EPS && uppers.find(u => Math.abs(u.x - d.x) < EPS && Math.abs(u.y - d.y) < EPS);
      const base = d.z + d.heightMm;
      const limit = Math.min(c.h, c.doorHeightMm ?? Infinity, d.z + (p.maxH ?? p.h), upper?.z ?? Infinity);
      const a = d.lengthMm * d.widthMm;
      if (d.z <= EPS) floorArea += a;
      deckArea += a;
      boards += a * d.heightMm;
      capacity += a * (limit - base);
      const batch = sequence.get(d.id);
      const extra = batch.topOffSteps.flatMap(s => s.placementIndices);
      baseCount += batch.placementIndices.length;
      topOffCount += extra.length;
      const blocks = [...batch.placementIndices, ...extra].map((i, j) => {
        const b = result.placements[i], o = b.orientation, product = input.products[b.productIndex];
        const volume = product.originalVolumeMm3 ?? product.l * product.w * product.h;
        if (j < batch.placementIndices.length) baseCargo += volume;
        else topOffCargo += volume;
        planned += o.lengthMm * o.widthMm * o.heightMm;
        if (Math.abs(b.z - base) < EPS) firstArea += o.lengthMm * o.widthMm;
        return { x: b.x, y: b.y, l: o.lengthMm, w: o.widthMm, top: b.z + o.heightMm };
      });
      if (!upper && !topOff) add('roof', footprint(d), limit, c.h, d);
      surfaces(footprint(d), blocks, base, (r, z) => {
        if (!topOff || upper) return add(z === base ? 'edge' : 'top', r, z, limit, d);
        // A carton placed inside the container may straddle the original pallet limit.
        // Split only air above the final surface, never the occupied carton.
        const ceiling = c.h - (p.topOff.clearanceMm ?? 0);
        add(z === base ? 'edge' : 'top', r, z, Math.min(limit, ceiling), d);
        add('supplement', r, Math.max(z, limit), ceiling, d);
        add('reserve', r, Math.max(z, ceiling), c.h, d);
      });
    }
  }
  const unused = (count - cabinets.size) * c.l * c.w * c.h;
  const cargo = baseCargo + topOffCargo;
  return { cabinetArea, cabinetVolume, floorArea, firstArea, deckArea, capacity, cargo,
    baseCargo, topOffCargo, baseCount, topOffCount,
    boards, tolerance: Math.max(0, planned - cargo), unused, volumes, regions };
}

const css = `
.ps{font-size:12px;color:var(--muted);line-height:1.5;display:grid;gap:9px;padding:12px 16px;font-variant-numeric:tabular-nums}
.ps section,.ps header{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px}
.ps h2{margin:0 auto 0 0;font-size:14px;color:var(--text)}
.ps .ps-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(135px,100%),1fr));gap:6px}
.ps .ps-metrics div{padding:7px 9px;border-radius:7px;background:var(--bg)}
.ps b{display:block;color:var(--text);font-size:16px}
.ps select,.ps .ghost{border:1px solid var(--line);background:#fff;color:var(--text);font:inherit;border-radius:6px;padding:4px 8px}
.ps .ghost[aria-pressed=true]{background:var(--blue2);border-color:#c2d9fb;color:var(--blue)}
.ps .ghost:disabled{color:var(--muted);cursor:default}
.ps i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px}
.ps summary{cursor:pointer}
.ps p{margin:5px 0 0}
`;

const cleanup = new WeakMap();
export function renderPalletSpace(host, input, result) {
  cleanup.get(host)?.();
  host.hidden = true;
  host.replaceChildren();
  let data = measurePalletSpace(input, result);
  if (!data) return;
  const viewer = window.cargoViewer, scene = document.getElementById('scene');
  const containers = [...new Set(result.loadingSteps.map(s => s.containerIndex))];
  host.hidden = false;
  host.innerHTML = `<style>${css}</style><div class="ps ${host.closest('.card') ? '' : 'card'}">
    <header><h2>空间利用</h2>
      <select aria-label="查看空间利用的货柜" ${input.container.quantity > 1 ? '' : 'hidden'}>
        <option value="">全部 ${input.container.quantity ?? 1} 柜</option>
        ${containers.map(i => `<option value="${i}">柜 ${i + 1}</option>`).join('')}
      </select>
      <button type="button" class="ghost" aria-pressed="false">显示未用空间</button>
    </header>
    <div class="ps-metrics"></div>
    <div class="ps-split" hidden></div>
    <section aria-label="按类别查看未用空间"></section>
    <div role="status"></div>
    <details><summary></summary>
      <p>柜底覆盖只计落地托。首层利用按每托贴板箱底的规划面积计算，含公差。限高内空间按实际托面面积乘可堆净高，包含留边，扣除板厚，并受柜门净高和上层托盘限制。</p>
      <p>货箱体积按原始尺寸计算。整柜占比以所选柜内容积为分母，全部柜含未用柜。余隙分散且受尺寸、支撑和承重限制，不能直接折算成可加箱数。</p>
    </details>
  </div>`;
  const select = host.querySelector('select'), toggle = host.querySelector('header button');
  const categories = host.querySelector('section'), status = host.querySelector('[role=status]');
  const metric = (title, n, d, unit) => `<div>${title}<b>${percent(n, d)}</b>${amount(n / unit)} / ${unit === 1e6 ? area(d) : cubic(d)}</div>`;
  let chosen = '', partial = false;
  function draw() {
    const active = !!chosen && !partial;
    toggle.disabled = partial || !data.regions.length;
    toggle.setAttribute('aria-pressed', active);
    toggle.textContent = active ? '隐藏未用空间' : '显示未用空间';
    for (const button of categories.children) {
      button.disabled = partial;
      button.setAttribute('aria-pressed', active && (chosen === 'all' || chosen === button.dataset.kind));
    }
    const regions = active ? data.regions.filter(r => chosen === 'all' || chosen === r.kind) : [];
    viewer.showPalletSpaces(regions);
    status.textContent = partial ? '仅统计完整方案。点击“显示完整方案”后可查看余隙。'
      : active ? (types[chosen]?.[2] ?? '点类别可单独查看。') + ' 点击色块看尺寸和原因，按住 Shift 点选后方货箱。'
      : '点击类别查看三维余隙。零散空隙不能直接折算成可加箱数。';
  }
  function describe() {
    host.querySelector('.ps-metrics').innerHTML = metric('柜底覆盖', data.floorArea, data.cabinetArea, 1e6)
      + metric('托面首层利用', data.firstArea, data.deckArea, 1e6)
      + metric(input.pallet.topOff?.enabled ? '整托限高内利用' : '限高内体积利用', data.baseCargo, data.capacity, 1e9)
      + metric('原箱占整柜', data.cargo, data.cabinetVolume, 1e9);
    if (input.pallet.topOff?.enabled) {
      const split = host.querySelector('.ps-split');
      split.hidden = false;
      split.textContent = `整托 ${data.baseCount} 箱（${cubic(data.baseCargo)}）+ 柜内补装 ${data.topOffCount} 箱（${cubic(data.topOffCargo)}）= ${data.baseCount + data.topOffCount} 箱（${cubic(data.cargo)}）。整托限高内利用只计进柜前货箱。`;
    }
    categories.innerHTML = Object.entries(types).filter(([k]) => data.volumes[k] > 0)
      .map(([k, [name, color]]) => `<button type="button" class="ghost" data-kind="${k}"><i style="background:${color}"></i>${name} ${cubic(data.volumes[k])}</button>`).join('');
    const summary = ['计算口径', '板厚占用 ' + cubic(data.boards)];
    if (data.tolerance > 0) summary.push('公差预留 ' + cubic(data.tolerance));
    if (data.unused > 0) summary.push('未用柜 ' + cubic(data.unused));
    const door = data.regions.find(r => r.kind === 'door');
    if (door && (select.value || containers.length === 1)) summary.push('柜 ' + (door.containerIndex + 1) + ' 门口余长 ' + mm(door.l) + ' mm');
    host.querySelector('summary').textContent = summary.join(' · ');
    draw();
  }
  toggle.onclick = () => { chosen = chosen ? '' : 'all'; draw(); };
  categories.onclick = e => {
    const kind = e.target.closest('button')?.dataset.kind;
    if (kind) { chosen = chosen === kind ? '' : kind; draw(); }
  };
  select.onchange = () => {
    data = measurePalletSpace(input, result, select.value ? Number(select.value) : null);
    if (chosen && !data.volumes[chosen]) chosen = 'all';
    describe();
  };
  function onScene(event) {
    partial = event.detail !== result.sceneItems.length;
    draw();
  }
  scene.addEventListener('cargoscenechange', onScene);
  const clear = () => {
    if (cleanup.get(host) !== clear) return;
    cleanup.delete(host);
    scene.removeEventListener('cargoscenechange', onScene);
    viewer.showPalletSpaces();
    host.replaceChildren();
    host.hidden = true;
  };
  cleanup.set(host, clear);
  describe();
  return clear;
}
