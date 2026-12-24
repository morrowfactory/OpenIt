import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const labels = JSON.parse(read('client/src/i18n/labels.json'));
const context = { window: {} };
for (const file of ['cargo/assets/messages.js', 'client/public/releases/messages.js']) {
  vm.runInNewContext(read(file), context);
}
for (const [, script] of read('cargo/releases/index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  vm.runInNewContext(script, context);
}
const { cargoMessages, releaseMessages } = context.window;

test('每条文案覆盖七种外语，日语以外不含汉字，变量与原文一致', () => {
  const variables = s => (s.match(/\{\w+\}/g) || []).sort();
  for (const dict of [labels, cargoMessages, releaseMessages]) {
    for (const [key, values] of Object.entries(dict)) {
      assert.equal(values.length, 7, key);
      values.forEach((value, i) => {
        assert.ok(value.trim(), key);
        if (i !== 4) assert.doesNotMatch(value, /\p{Script=Han}/u, key);
        assert.deepEqual(variables(value), variables(key), key);
      });
    }
  }
  assert.deepEqual([...labels['发布日志']], [...cargoMessages['发布日志']]);
  assert.deepEqual([...labels['发布日志']], [...releaseMessages['发布日志']]);
});

test('两个产品共用八语关于我们页面，保留三处官网链接和产品名', () => {
  const stories = JSON.parse(read('client/src/i18n/about.json'));
  assert.deepEqual(Object.keys(stories).sort(), ['ar', 'de', 'en', 'es', 'fr', 'ja', 'ru', 'zh']);
  assert.deepEqual(labels['关于我们'], [...cargoMessages['关于我们']]);
  assert.match(read('cargo/index.html'), /<footer[^>]*>[^]*?href="\/about"[^>]*>关于我们/);
  assert.match(read('client/src/components/SiteChrome.tsx'), /"\/about"/);
  for (const [code, story] of Object.entries(stories)) {
    assert.deepEqual(Object.keys(story).sort(), Object.keys(stories.zh).sort());
    for (const [key, text] of Object.entries(story)) {
      assert.ok(text.trim(), code + '.' + key);
      if (!['zh', 'ja'].includes(code)) assert.doesNotMatch(text, /\p{Script=Han}/u);
      assert.deepEqual(text.match(/\{\w+\}/g), stories.zh[key].match(/\{\w+\}/g));
    }
  }
});

test('零件云图界面文案和新增加的中文翻译键必须收录', () => {
  const zh = read('client/src/i18n/index.tsx').split('const zh: Dictionary = {')[1].split('};')[0];
  const check = text => {
    if (/\p{Script=Han}/u.test(text)) assert.ok(Object.hasOwn(labels, text.trim().replace(/\s+/g, ' ')), text);
  };
  for (const [, text] of zh.matchAll(/:\s*("(?:[^"\\]|\\.)*")/g)) check(JSON.parse(text));
  for (const dir of ['client/src/pages', 'client/src/components']) {
    for (const file of readdirSync(new URL('../' + dir, import.meta.url)).filter(f => f.endsWith('.tsx'))) {
      for (const [, text] of read(dir + '/' + file).matchAll(/\bui\(("(?:[^"\\]|\\.)*")\)/g)) check(JSON.parse(text));
    }
  }
});

test('装柜结果、校验提示和外部产品名称分开处理', () => {
  const window = { cargoMessages, openItLocale: { language: 'en', index: 0 }, cargoProductText: () => ['产品甲', '订单'] };
  vm.runInNewContext(read('cargo/assets/locale.js'), {
    window, document: { querySelector: () => ({ nodeType: 9 }) },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, MutationObserver: class { observe() {} }
  });
  assert.equal(window.cargoText('产品甲 · 12 箱'), '产品甲 · 12 boxes');
  assert.equal(window.cargoText('订单'), '订单');
  assert.equal(window.cargoText(12), 12);
  assert.equal(window.cargoText('第 3 / 12 步 · 第 3 托就位'), 'Step 3 / 12 · Position pallet 3');
  assert.equal(window.cargoText('第 1、2 列'), 'Columns 1, 2');
  assert.equal(window.cargoText('装柜助手 · 装柜方案'), 'Open Cargo · Container load plan');
  assert.equal(window.cargoText('主托盘长度 mm'), 'Pallet length mm');
  assert.equal(window.cargoText('空托盘高度（mm）'), 'Empty pallet height (mm)');
  assert.equal(window.cargoText('比当前多装 4 箱'), 'Additional boxes vs. current plan: 4 boxes');
  assert.doesNotMatch(window.cargoText('请先确认柜门净高、进叉余量和承重。'), /\p{Script=Han}/u);
  window.openItLocale.index = -1;
  assert.equal(window.cargoText('使用柜数'), '使用柜数');
});

test('中文产品名、装柜和制图术语跨页面一致', () => {
  const planner = read('cargo/index.html');
  assert.match(planner, /<title>装柜助手<\/title>/);
  for (const file of ['cargo/index.html', 'cargo/releases/index.html', 'client/public/releases/index.html']) {
    assert.match(read(file), /装柜助手/);
    assert.doesNotMatch(read(file), /Open Cargo/);
  }
  assert.deepEqual([...cargoMessages['装柜助手']], labels['装柜助手']);
  assert.deepEqual([...cargoMessages['载重']], ['Payload', 'Carga útil', 'Charge utile', 'Грузоподъёмность', '最大積載重量', 'Nutzlast', 'الحمولة النافعة']);
  for (const values of Object.values(cargoMessages)) assert.doesNotMatch(values[4], /充電|クリーニング|支払い/);
  assert.equal(labels['图层'][2], 'Calques');
  assert.deepEqual(labels['顶点'], labels['顶点数']);
});
