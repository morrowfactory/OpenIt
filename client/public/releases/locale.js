(() => {
  const { index } = window.openItLocale;
  if (index < 0) return;
  const t = key => window.releaseMessages[key][index];
  const cargo = location.pathname.startsWith('/cargo/');
  const product = cargo ? 'Open Cargo' : 'OpenIt';
  const title = product + ' · ' + t('发布日志');
  document.title = title;
  // Resolve the language before the browser paints the Chinese source document.
  document.documentElement.style.visibility = 'hidden';
  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.style.visibility = '';
    document.querySelector('h1').textContent = title;
    document.querySelector('nav a').textContent = '← ' + product;
    document.querySelector('header a').textContent = (cargo ? 'OpenIt' : 'Open Cargo') + ' · ' + t('发布日志') + ' →';
    const history = {
      '734b7f3': '发布日志独立页面', '8d5d349': '发布日志独立页面',
      faef8b6: '修复图纸文字', c854da0: '新增发布日志',
      '31ea586': cargo ? '步骤回放' : '示例和测量', dff3701: '本地引擎',
      '86a793c': '方案标签', e9c4632: '补箱优化',
    };
    for (const row of document.querySelectorAll('ol li')) {
      const note = row.querySelector('p');
      const key = history[row.querySelector('code').textContent] || note.textContent;
      note.textContent = t(Object.hasOwn(window.releaseMessages, key) ? key : '版本更新');
    }
  });
})();