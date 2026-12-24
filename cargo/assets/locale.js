// The solver, stored snapshots and validation rules use the original strings.
// Translate only displayed text and accessibility labels, never input values or markup.
(() => {
  const messages = window.cargoMessages;
  const originals = new WeakMap();
  const attributes = ['title', 'aria-label', 'placeholder', 'alt'];
  const han = /[\u3400-\u9fff]/;
  const phrases = Object.keys(messages).sort((a,b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const punctuation = { '，': ', ', '。': '. ', '；': '; ', '：': ': ', '（': ' (', '）': ')',
    '「': '“', '」': '”', '！': '!', '？': '?', '、': ', ' };
  const numbered = '第 (\\d+(?: / \\d+|(?:、\\d+)+)?) (?:托就位|托|步|列)';
  const pattern = new RegExp([numbered, ...phrases, ...Object.keys(punctuation)].join('|'), 'gu');

  function translate(text) {
    const { index, language } = window.openItLocale;
    if (index < 0 || typeof text !== 'string' || !han.test(text)) return text;
    const tokens = window.cargoProductText?.() || [];
    if (tokens.includes(text)) return text;
    // Mark ranges occupied by customer names and SKUs so embedded labels stay intact.
    const protectedRanges = [];
    for (const token of tokens) {
      if (!token || !han.test(token)) continue;
      for (let pos = text.indexOf(token); pos !== -1; pos = text.indexOf(token, pos + token.length)) {
        protectedRanges.push([pos, pos + token.length]);
      }
    }
    return text.replace(pattern, (key, number, offset) => {
      if (protectedRanges.some(([a,b]) => a < offset + key.length && b > offset)) return key;
      if (number) {
        const template = messages[key.replace(number, '{n}')][index];
        const separator = language === 'ja' ? '、' : language === 'ar' ? '، ' : ', ';
        return template.replace('{n}', number.replaceAll('、', separator));
      }
      if (key in punctuation) return language === "ja" ? key : punctuation[key];
      const word = messages[key][index];
      if (language === 'ja') return word;
      const before = /[0-9A-Za-z\u3400-\u9fff]/.test(text[offset-1] || '') ? ' ' : '';
      const after = /[0-9A-Za-z]/.test(text[offset+key.length] || '') ? ' ' : '';
      return before + word + after;
    });
  }

  function update(node, attr) {
    const current = attr ? node.getAttribute(attr) : node.data;
    if (!current) return;
    const cache = originals.get(node) || {};
    const last = cache[attr];
    const source = last?.output === current ? last.source : current;
    if (!han.test(source)) return;
    const output = translate(source);
    cache[attr] = { source, output };
    originals.set(node, cache);
    if (current === output) return;
    if (attr) node.setAttribute(attr, output);
    else node.data = output;
  }

  function localize(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.parentElement?.closest('script,style,textarea,[translate="no"]')) update(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches('script,style,textarea')) return;
    for (const attr of attributes) if (node.hasAttribute(attr)) update(node, attr);
    for (const child of node.childNodes) localize(child);
  }

  window.cargoText = translate;
  window.localizeCargo = localize;
  document.title = '装柜助手 · 装柜方案';
  localize(document.querySelector('title'));
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') update(record.target, record.attributeName);
      else if (record.type === 'characterData') localize(record.target);
      else for (const child of record.addedNodes) localize(child);
    }
  }).observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributeFilter: attributes
  });
})();