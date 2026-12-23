import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';

const source = readFileSync(new URL('./assets/product-list.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const escape = html.match(/function escapeHtml[^\n]+/)[0];
const { renderProductList, showProductLoads } = new Script(escape + '\n' + source +
  '\n({renderProductList, showProductLoads})').runInNewContext({ document: { createElement: () => ({}) } });

test('折叠产品行保留全部输入字段，历史未知顶载保持空值，产品文字不能变成标签', () => {
  const body = { querySelectorAll: () => [] };
  const item = { name: '<img src=x>', sku: 'A"1', l: 520, w: 380, h: 310, q: 620, kg: 8.5,
    rotate: true, side: true, group: 1, stackable: true, maxLayers: 99, maxTopKg: null };
  renderProductList(body, [item]);
  assert.doesNotMatch(body.innerHTML, /<img/);
  assert.match(body.innerHTML, /&lt;img src=x&gt;/);
  assert.match(body.innerHTML, /aria-expanded="false"/);
  assert.match(body.innerHTML, /data-k="maxTopKg" value=""/);
  assert.deepEqual([...body.innerHTML.matchAll(/data-i="0" data-k="(\w+)"/g)].map(m => m[1]).sort(),
    ['group', 'h', 'kg', 'l', 'maxLayers', 'maxTopKg', 'q', 'rotate', 'side', 'stackable', 'w']);
});

test('产品行显示原单装载明细，切换到待计算时清除旧结果', () => {
  const load = { replaceChildren() { this.children = []; }, append(...children) { this.children = children; } };
  const detail = {};
  const body = { querySelectorAll: () => [{ querySelector: key => key === '.product-load' ? load : detail }] };
  showProductLoads(body, [{ loaded: 460, left: 160, unloadedReason: '托盘已用完' }], [145]);
  assert.equal(load.children[0], '已装 460');
  assert.equal(load.children[1].textContent, '余 160 箱');
  assert.match(detail.textContent, /整托 315 箱 · 补装 145 箱.*托盘已用完/);
  showProductLoads(body, null);
  assert.ok(load.hidden && detail.hidden);
  assert.equal(detail.textContent, '');
  assert.deepEqual(load.children, []);
});
