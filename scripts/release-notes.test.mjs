import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { indexHistory, renderNotes } from './release-notes.mjs';

const viewer = readFileSync(new URL('../client/public/releases/index.html', import.meta.url), 'utf8');
const cargo = readFileSync(new URL('../cargo/releases/index.html', import.meta.url), 'utf8');
const oldViewer = 'faef8b62a8428cd06040142efec1e40c03938c0b', oldCargo = 'c854da0eee92befff35c8615d9eb928315b7394c';
const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40);
const sec = Date.parse('2026-12-23T16:00:00Z') / 1000;
const history = indexHistory([
  [oldViewer, sec - 1, '修复 DWG'],
  [a, sec, '调整日志', '零件云图：独立页面|Open Cargo：装柜记录'],
  [b, sec + 1, '未上线'],
  [c, sec + 2, '修复 <标注> & 排版（#123）'],
].map(row => row.join('\0')).join('\n'));

test('按北京日期和第一父链编号，仅包含发布过的版本，重发不重复', () => {
  const first = renderNotes(viewer, '', history, 'viewer', a, 'publish', oldViewer);
  assert.match(first, /V261224\.1/);
  assert.match(first, /独立页面/);
  assert.match(first, /V261223\.13.*faef8b6.*DWG/);
  assert.doesNotMatch(first, /装柜记录/);
  const next = renderNotes(viewer, first, history, 'viewer', c, 'publish', a);
  assert.match(next, /V261224\.3.*修复 &lt;标注&gt; &amp; 排版/);
  assert.doesNotMatch(next, /未上线|#123/);
  assert.equal(renderNotes(viewer, next, history, 'viewer', c, 'publish', c), next);
  assert.equal(renderNotes(viewer, first, history, 'viewer', c, 'keep'), first);
});

test('装柜助手独立生成，国内站重建字节一致，异常历史阻止发布', () => {
  const page = renderNotes(cargo, '', history, 'cargo', a, 'publish', oldCargo);
  assert.match(page, /装柜记录/);
  assert.doesNotMatch(page, /独立页面|faef8b6/);
  assert.equal(renderNotes(cargo, page, history, 'cargo', a, 'mirror', a), page);
  assert.throws(() => renderNotes(cargo, page, history, 'cargo', c, 'mirror', c));
  assert.throws(() => renderNotes(viewer, '', history, 'viewer', c, 'publish', a));
  assert.throws(() => renderNotes(viewer, page.replace(a, a + ',' + a), history, 'viewer', c, 'publish'));
});

test('工作台只保留入口，独立日志继承旧版记录并与零件云图互链', () => {
  const planner = readFileSync(new URL('../cargo/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(planner, /data-revisions|id="cargo-releases"/);
  assert.match(planner, /<footer[^>]*>\s*<a href="\/cargo\/releases\/" target="_blank"/);
  assert.ok(viewer.includes('href="/cargo/releases/"'));
  assert.ok(cargo.includes('href="/releases/"'));
  const legacy = '<section id="cargo-releases"><ol data-revisions="' + a + '"></ol></section>';
  const page = renderNotes(cargo, legacy, history, 'cargo', c, 'publish', a);
  assert.ok(page.includes('data-revisions="' + c + ',' + a + '"'));
  assert.equal(page.match(/<p>装柜记录<\/p>/g)?.length, 1);
  assert.equal(renderNotes(cargo, page, history, 'cargo', c, 'mirror', c), page);
});
