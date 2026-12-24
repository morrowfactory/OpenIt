import { palletBatches, topOffNotice } from './export.js?v=pallet-3';

// The accepted load sequence owns pallet membership, including double stacks.
// Local coordinates start at the upper surface of each pallet, not the floor.
const mm = n => Number(n.toFixed(6));
const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const color = product => /^#[0-9a-f]{6}$/i.test(product.color) ? product.color : '#8794a1';
const number = n => String(n).padStart(2, '0');
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);

function localBox(box, deck) {
  const d = box.orientation;
  return { product: box.productIndex, x: mm(box.x - deck.x), y: mm(box.y - deck.y),
    z: mm(box.z - deck.z - deck.heightMm), l: d.lengthMm, w: d.widthMm, h: d.heightMm, code: d.code };
}

function packingPattern(step, deck, result, input) {
  const boxes = step.placementIndices.map(index => localBox(result.placements[index], deck))
    .sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
  const columns = [], latest = new Map(), counts = new Map(), layers = new Map();
  for (const box of boxes) {
    const key = [box.product, box.x, box.y, box.l, box.w, box.h, box.code].join('/');
    let column = latest.get(key);
    // Never merge a changed orientation, SKU, or interrupted vertical run.
    if (!column || mm(column.z + column.n * column.h) !== box.z) {
      column = { ...box, id: columns.length + 1, n: 0 };
      columns.push(column);
      latest.set(key, column);
    }
    column.n++;
    counts.set(box.product, (counts.get(box.product) ?? 0) + 1);
    if (!layers.has(box.z)) layers.set(box.z, []);
    layers.get(box.z).push(column);
  }
  const weight = sum([...counts], ([i, n]) => input.products[i].kg * n);
  return { columns, counts, layers, weight, l: step.lengthMm, w: step.widthMm,
    height: step.heightMm, typeIndex: deck.palletTypeIndex ?? 0 };
}

export function buildPalletGuide(input, result) {
  if (input.mode !== 'pallet' || !result?.audit?.valid || !result.operations?.valid) return;
  const decks = new Map(result.palletPlacements.map(p => [p.id, p]));
  const cabinets = palletBatches(result), patterns = new Map(), byId = new Map();
  for (const list of cabinets.values()) for (const step of list) {
    const deck = decks.get(step.palletId), pattern = packingPattern(step, deck, result, input);
    const key = JSON.stringify([pattern.typeIndex, pattern.l, pattern.w, deck.heightMm, pattern.columns]);
    if (!patterns.has(key)) patterns.set(key, { ...pattern, id: number(patterns.size + 1), uses: 0 });
    const shared = patterns.get(key);
    shared.uses++;
    step.pattern = shared;
    step.boardMm = deck.heightMm;
    step.extras = step.topOffSteps.map(s => ({
      ...localBox(result.placements[s.placementIndices[0]], deck), id: s.sequence,
    }));
    byId.set(step.palletId, step);
  }
  if (cabinets.size) return { input, result, cabinets, byId, patterns: [...patterns.values()] };
}

const typeName = i => i ? '附托 ' + i : '主托';

function deckSummary(guide) {
  const p = guide.input.pallet;
  if (!p.alternatives?.length) return '';
  const types = [p, ...p.alternatives], used = types.map(() => 0);
  for (const pattern of guide.patterns) used[pattern.typeIndex] += pattern.uses;
  return '<div class="pg-row pg-note"><b>全单已用 / 可用</b>' + types.map((t, i) =>
    `<span>${typeName(i)} · ${mm(t.l)} × ${mm(t.w)} mm · ${used[i]} / ${Number(t.qty)} 托</span>`
  ).join('') + '</div>';
}

const css = `
.pg{font-size:13px;line-height:1.55;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;color:#17212b}
.pg .pg-wrap{display:grid;gap:10px;padding:14px 16px;grid-template-columns:minmax(0,1fr)}
.pg .pg-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.pg .pg-between{justify-content:space-between}
.pg select{border:1px solid #d4dce5;background:#fff;border-radius:7px;color:inherit;font:inherit;padding:6px;max-width:100%}
.pg .pg-note{font-size:12px;color:#546376}
.pg .pg-floor{position:relative;background:#f1f4f7;border:1px solid #9aaabb;border-left:3px solid #3073bb;border-right:3px dashed #ca7c25;container-type:inline-size}
.pg .pg-slot{display:grid;position:absolute;place-items:center;padding:0;border:1px solid #8295a7;background:#dde7ef;color:#24364e;font:600 clamp(9px,2cqw,14px) system-ui;overflow:hidden}
.pg button.pg-slot{cursor:pointer}
.pg .pg-slot[aria-pressed=true]{background:#1768e5;color:white;border-color:#104794}
.pg button.pg-slot:is(:hover,:focus-visible){outline:2px solid #17212b;outline-offset:-2px}
.pg .pg-figure{display:flex;align-items:center;flex-wrap:wrap;gap:12px 18px}
.pg .pg-view{width:min(100%,224px);margin:auto}
.pg .pg-figure svg{width:100%;height:174px;display:block}
.pg .pg-info{flex:1 1 214px;min-width:0}
.pg .pg-items{display:grid;gap:4px;margin:7px 0}
.pg .pg-mark{display:inline-block;width:9px;height:9px;margin-right:5px;border-radius:2px}
.pg table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px}
.pg th,.pg td{border-bottom:1px solid #dde4eb;text-align:start;padding:5px 3px;vertical-align:top}
.pg th{color:#495a70;font-weight:500}
.pg th:first-child{width:10%}
.pg summary{cursor:pointer;color:#1459bd}
.pg .pg-diagrams{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;text-align:center}
.pg .pg-diagrams svg{width:100%;height:44mm}
.pg .pg-diagrams>div,.pg tr,.pg .pg-floor{break-inside:avoid}
.pg h2,.pg h3{break-after:avoid}
.pg .pg-page{break-before:page}
`;

function floorMap(guide, list, selected) {
  const { l, w } = guide.input.container;
  const free = guide.result.metrics.containerDiagnostics.find(d => d.containerIndex === list[0].containerIndex)?.continuousDoorFreeMm;
  const contents = [false, true].map(upper => {
    const steps = list.filter(s => (s.z > 0) === upper);
    if (!steps.length) return '';
    const slots = steps.map(s => {
      const pos = `left:${s.x / l * 100}%;top:${s.y / w * 100}%;width:${s.lengthMm / l * 100}%;height:${s.widthMm / w * 100}%`;
      const tag = selected ? 'button' : 'div';
      const action = selected ? `type="button" data-step="${s.palletNumber}" aria-pressed="${selected === s}" aria-label="第 ${s.palletNumber} 托，${batchCount(s)}"` : '';
      return `<${tag} class="pg-slot" style="${pos}" ${action}>${number(s.palletNumber)}</${tag}>`;
    }).join('');
    return `<div class="pg-row pg-between pg-note" dir="ltr"><span>柜头 · ${upper ? '上托' : '底托'}</span><span>柜门${free == null ? '' : ' · 连续余长 ' + mm(free) + ' mm'}</span></div>
      <div class="pg-floor" style="aspect-ratio:${Number(l)}/${Number(w)}">${slots}</div>`;
  });
  return contents.join('');
}

function diagram(guide, pattern, columns, showCount) {
  const unit = Math.max(pattern.l, pattern.w) / 178;
  const shapes = columns.map(c => {
    const label = showCount ? c.id + '×' + c.n : String(c.id);
    const fits = c.w >= unit * 16 && c.l >= unit * 8 * label.length;
    return `<rect x="${c.x}" y="${c.y}" width="${c.l}" height="${c.w}" fill="${color(guide.input.products[c.product])}" fill-opacity=".38" stroke="#60768c" stroke-width="${unit}"/>
      ${fits ? `<text x="${c.x + c.l / 2}" y="${c.y + c.w / 2}" text-anchor="middle" dominant-baseline="central" font-size="${unit * 12}">${label}</text>` : ''}`;
  });
  return `<svg role="img" aria-label="托面俯视图，左侧靠柜头，右侧靠柜门" viewBox="0 0 ${pattern.l} ${pattern.w}">
    <rect width="100%" height="100%" fill="#f2f5f9" stroke="#59748d" stroke-width="${unit * 2}"/>${shapes.join('')}</svg>`;
}

function inventory(guide, pattern) {
  const ids = new Map([...pattern.counts].map(([i]) => [i, []]));
  for (const column of pattern.columns) ids.get(column.product).push(column.id);
  return '<div class="pg-items">' + [...pattern.counts].map(([i, n]) => {
    const p = guide.input.products[i];
    const columns = ids.get(i);
    const label = columns.length > 8 ? `共 ${columns.length} 列` : `第 ${columns.join('、')} 列`;
    return `<div><i class="pg-mark" style="background:${color(p)}"></i><b>${escape(p.sku)} × ${n} 箱</b> ${escape(p.name)} · ${label}</div>`;
  }).join('') + '</div>';
}

function dimensions(guide, p) {
  const { maxH, h, emptyWeightKg } = guide.input.pallet;
  const gross = Number.isFinite(emptyWeightKg) ? `含托 ${mm(p.weight + emptyWeightKg)} kg` : '自重未填';
  const limit = maxH ?? h;
  const type = guide.input.pallet.alternatives?.length ? typeName(p.typeIndex) : '托面';
  return `货重 ${mm(p.weight)} kg · ${gross}<br>含托高 ${mm(p.height)} mm${Number.isFinite(limit) ? ' · 距限高 ' + mm(limit - p.height) + ' mm' : ''}
    <br>${type} ${p.l} × ${p.w} mm · ${p.l === p.w ? '方托' : p.w < p.l ? '短边朝门' : '长边朝门'}`;
}

const direction = { LWH: '正放', WLH: '正放转向', LHW: '宽作高', HLW: '宽作高转向', WHL: '长作高', HWL: '长作高转向' };

function columnTable(guide, pattern) {
  const rows = pattern.columns.map(c => `<tr><td>${c.id}</td><td>${c.product + 1} · ${escape(guide.input.products[c.product].sku)} × ${c.n}</td>
    <td>${c.x}, ${c.y}, ${c.z}</td><td>${c.l} × ${c.w} × ${c.h} · ${escape(direction[c.code] ?? c.code)}</td></tr>`);
  return `<div class="pg-note">左侧靠柜头，右侧靠柜门。托面左上角为原点，X 向右、Y 向下、Z 由托面向上。按箱底高度从低到高放置，跨列箱须等下方各列支撑到位。单位 mm。</div>
    <table><thead><tr><th>列</th><th>产品 × 箱数</th><th>起点 X, Y, Z</th><th>规划长 × 宽 × 高 · 朝向</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function remainder(guide) {
  return guide.result.unloaded.map(item => `<div>${escape(guide.input.products[item.productIndex].sku)} · 余 ${item.remaining} 箱 · ${escape(item.reason)}</div>`).join('');
}

function cabinetSummary(list) {
  return `柜 ${list[0].containerIndex + 1} · ${list.length} 托 · ${countText(sum(list, s => s.cartonCount), sum(list, s => s.extras.length))}`;
}

function countText(base, extra) {
  return extra ? `整托 ${base} 箱 + 补装 ${extra} 箱 = ${base + extra} 箱` : `${base} 箱`;
}

const batchCount = step => countText(step.cartonCount, step.extras.length);

function order(list, step) {
  const last = list.at(-1);
  return `装 ${step.sequence} / 卸 ${last.sequence + last.extras.length + 1 - step.sequence}`;
}

function extraTable(guide, list, step) {
  if (!step.extras.length) return '';
  const layers = new Map();
  let height = step.heightMm;
  const rows = step.extras.map((box, i) => {
    if (!layers.has(box.z)) layers.set(box.z, []);
    layers.get(box.z).push(box);
    height = Math.max(height, box.z + box.h + step.boardMm);
    const operation = step.topOffSteps[i];
    return `<tr><td>${order(list, operation)}</td><td>${box.product + 1} · ${escape(guide.input.products[box.product].sku)}</td>
      <td>${box.x}, ${box.y}, ${box.z}</td><td>${box.l} × ${box.w} × ${box.h} · ${escape(direction[box.code] ?? box.code)}</td>
      <td>${Number.isFinite(operation.carryZMm) ? mm(operation.carryZMm) : '未核实'}</td></tr>`;
  });
  const cargoKg = step.pattern.weight + sum(step.extras, b => guide.input.products[b.product].kg);
  return `<h3>第 ${step.palletNumber} 托 · 柜内补装 ${rows.length} 箱</h3>
    <div>补后含托高 ${mm(height)} mm · 合计货重 ${mm(cargoKg)} kg · 距柜顶 ${mm(guide.input.container.h - height - step.z)} mm</div>
    <div class="pg-note">本柜第 ${step.sequence} 步整托就位后，按装载步号依次补箱。图内为步号，左侧靠柜头，X 向柜门、Y 向下、Z 自托面向上。单位 mm。</div>
    <div class="pg-diagrams">${[...layers].map(([z, boxes]) =>
      `<div>${diagram(guide, step.pattern, boxes, false)}<div>箱底距托面 ${z} mm</div></div>`).join('')}</div>
    <table><thead><tr><th>步骤</th><th>行号 · 产品</th><th>托面 X, Y, Z</th><th>规划长 × 宽 × 高 · 朝向</th><th>搬运箱底距柜底</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function printPattern(guide, p) {
  const views = new Map();
  for (const [z, columns] of p.layers) {
    const key = columns.map(c => c.id).join(',');
    if (!views.has(key)) views.set(key, { columns, levels: [] });
    views.get(key).levels.push(z);
  }
  return `<section class="pg-page"><h2>码法 ${p.id} · 全单 ${p.uses} 托</h2>
    ${dimensions(guide, p)}${inventory(guide, p)}
    <h3>按箱底高度放箱 · 图内为列号</h3>
    <div class="pg-diagrams">${[...views.values()].map(view => `<div>${diagram(guide, p, view.columns, false)}
      <div>箱底距托面 ${view.levels.join('、')} mm</div></div>`).join('')}</div>
    ${columnTable(guide, p)}</section>`;
}

export function palletPrintHtml(guide) {
  const { input, result, cabinets, patterns } = guide;
  const p = input.pallet;
  const loaded = input.products.map(() => 0);
  const extras = input.products.map(() => 0);
  for (const step of result.loadingSteps) for (const index of step.placementIndices) {
    const product = result.placements[index].productIndex;
    loaded[product]++;
    if (step.topOff) extras[product]++;
  }
  const extra = sum(extras, n => n);
  const products = input.products.map((product, i) => `<tr><td>${i + 1}</td><td>${escape(product.sku)} · ${escape(product.name)}</td>
    <td>${mm(product.l)} × ${mm(product.w)} × ${mm(product.h)}</td><td>${mm(product.kg)}</td>
    ${extra ? `<td>${loaded[i] - extras[i]} / ${extras[i]}</td>` : ''}<td>${loaded[i]} / ${Number(product.q)}</td></tr>`);
  const lists = [...cabinets.values()].map(list => {
    const rows = list.map(s => `<tr><td>${number(s.palletNumber)}</td><td>${order(list, s)}</td><td>${s.pattern.id} · 组 ${s.priorityGroup}${p.alternatives?.length ? ' · ' + typeName(s.pattern.typeIndex) : ''}</td>
      <td>${s.cartonCount} 箱 · ${mm(s.pattern.weight)} kg</td>${extra ? `<td>${s.extras.length} / ${s.cartonCount + s.extras.length}</td>` : ''}<td>${mm(s.x)}, ${mm(s.y)}, ${mm(s.z)}</td></tr>`);
    return `<section class="pg-page"><h2>${cabinetSummary(list)}</h2>${floorMap(guide, list)}
      <p>托号按本柜装入顺序编号，卸货逆序。柜内坐标从俯视图左上角柜底起算，X 向柜门、Y 向下、Z 向上。</p>
      <table><thead><tr><th>托号</th><th>顺序</th><th>码法 · 装卸组</th><th>整托箱数 · 货重</th>${extra ? '<th>补装 / 总箱数</th>' : ''}<th>托底 X, Y, Z (mm)</th></tr></thead><tbody>${rows.join('')}</tbody></table>
      ${list.map(s => extraTable(guide, list, s)).join('')}</section>`;
  });
  return `<h2>托盘装柜作业指导书 · ${escape(input.container.code)}</h2>
    <p>${cabinets.size} 柜 · ${guide.byId.size} 托 · 已装 ${result.placements.length} 箱 · ${patterns.length} 种码法</p>
    ${extra ? `<p>${countText(result.placements.length - extra, extra)}。码法仅指进柜前整托。\n${topOffNotice}</p>` : ''}
    ${deckSummary(guide)}
    <p>托间净距 ≥ ${mm(p.gap ?? 50)} mm · 每边预留 ${Math.max(p.conservative ? 10 : 0, p.edgeMm ?? 0)} mm · 规划长宽高各加 ${mm(p.toleranceMm ?? 0)} mm</p>
    <div class="pg-note">求解器 ${escape(result.solverVersion)} · 布局指纹 ${escape(result.layoutFingerprint)}</div>
    <table><thead><tr><th>行号</th><th>产品</th><th>原尺寸 (mm)</th><th>单重 (kg)</th>${extra ? '<th>整托 / 补装</th>' : ''}<th>已装 / 订单</th></tr></thead><tbody>${products.join('')}</tbody></table>
    ${result.unloaded.length ? '<h3>未装明细</h3>' + remainder(guide) : ''}<h3>现场复核 · 几何校验不代表运输安全认证</h3>
    ${[...new Set([...result.warnings, ...result.audit.warnings, ...result.operations.warnings])].map(w => '<div>' + escape(w) + '</div>').join('')}
    ${lists.join('')}${patterns.map(pattern => printPattern(guide, pattern)).join('')}`;
}

function printGuide(guide) {
  document.querySelector('.pg-print')?.remove();
  const report = document.createElement('article');
  report.className = 'pg pg-print';
  report.innerHTML = `<style>${css}
    @media screen{.pg-print{display:none}}
    @media print{body>:not(.pg-print){display:none!important}body{margin:0;background:white}.pg-print{print-color-adjust:exact}}
    </style>${palletPrintHtml(guide)}`;
  document.body.append(report);
  window.localizeCargo?.(report);
  window.addEventListener('afterprint', () => report.remove(), { once: true });
  window.print();
}

export function renderPalletGuide(host, input, result, onSelect) {
  const guide = buildPalletGuide(input, result);
  if (!guide) {
    host.replaceChildren();
    return;
  }
  const { cabinets } = guide;
  host.innerHTML = `<style>${css}</style><section class="card pg">
    <div class="cardhead pg-row pg-between"><h2>逐托作业指导</h2><button type="button" class="ghost">全单打印 / 另存 PDF</button></div>
    <div class="pg-wrap">${deckSummary(guide)}
      ${input.pallet.topOff?.enabled ? `<div class="pg-note">码法仅指进柜前整托。${topOffNotice}</div>` : ''}
      <div class="pg-row">
      <select aria-label="作业货柜">${[...cabinets].map(([ci, list]) => `<option value="${ci}">柜 ${ci + 1}</option>`).join('')}</select>
      <select aria-label="查看托号"></select></div><div class="pg-note pg-summary"></div><div class="pg-map"></div><div class="pg-detail" aria-live="polite"></div>
      ${result.unloaded.length ? `<details><summary>未装原因</summary>${remainder(guide)}</details>` : ''}
    </div></section>`;
  const [container, pallet] = host.querySelectorAll('select');
  const map = host.querySelector('.pg-map'), detail = host.querySelector('.pg-detail');
  host.querySelector('button').onclick = () => printGuide(guide);
  let current;
  function show(step, notify = true) {
    if (!step) return;
    const list = cabinets.get(step.containerIndex), p = step.pattern;
    if (current?.containerIndex !== step.containerIndex) {
      container.value = String(step.containerIndex);
      host.querySelector('.pg-summary').textContent = cabinetSummary(list);
      pallet.innerHTML = list.map(s => `<option value="${s.palletNumber}">第 ${s.palletNumber} 托 · ${batchCount(s)}</option>`).join('');
      map.innerHTML = floorMap(guide, list, step);
    } else {
      map.querySelector('[aria-pressed=true]').setAttribute('aria-pressed', 'false');
      map.querySelector(`[data-step="${step.palletNumber}"]`).setAttribute('aria-pressed', 'true');
    }
    current = step;
    pallet.value = String(step.palletNumber);
    const levels = [...p.layers.keys()];
    // A shifted upper run can cover a different lower column in a combined plan.
    const allColumns = p.columns.every(c => !c.z);
    detail.innerHTML = `<div class="pg-row pg-between"><b>码法 ${p.id} · 全单 ${p.uses} 托</b>
      <span>组 ${step.priorityGroup} · ${order(list, step)} · 托底 (${mm(step.x)}, ${mm(step.y)}, ${mm(step.z)}) mm</span></div>
      <div class="pg-figure"><div class="pg-info">${inventory(guide, p)}<div class="pg-note">${dimensions(guide, p)}</div>
        <div class="pg-note">箱底距托面</div><select aria-label="托面俯视图层">${allColumns ? '<option value="">俯视 · 列号 × 箱数</option>' : ''}
        ${levels.map(z => `<option value="${z}">${z} mm · 列号</option>`).join('')}</select>
      </div><div class="pg-view"></div></div>
      <details><summary>各列位置与朝向 · ${p.columns.length} 列</summary>${columnTable(guide, p)}</details>
      ${extraTable(guide, list, step)}`;
    const select = detail.querySelector('select');
    select.onchange = () => {
      const all = select.value === '';
      detail.querySelector('.pg-view').innerHTML = diagram(guide, p, all ? p.columns : p.layers.get(+select.value), all);
    };
    select.onchange();
    if (notify) onSelect?.(step.palletId, step.containerIndex);
  }
  map.onclick = event => {
    const button = event.target.closest('[data-step]');
    if (button) show(cabinets.get(+container.value)[+button.dataset.step - 1]);
  };
  container.onchange = () => show(cabinets.get(+container.value)[0]);
  pallet.onchange = () => show(cabinets.get(+container.value)[+pallet.value - 1]);
  show(cabinets.values().next().value[0], false);
  return palletId => show(guide.byId.get(palletId), false);
}
