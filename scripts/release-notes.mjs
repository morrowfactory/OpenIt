import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const baseline = 'faef8b62a8428cd06040142efec1e40c03938c0b';
const marker = '<ol data-revisions="">';

export function indexHistory(log) {
  const commits = new Map(), days = new Map();
  for (const line of log.trimEnd().split('\n')) {
    const [sha, seconds, subject, body] = line.split('\0');
    const date = new Date((Number(seconds) + 28800) * 1000).toISOString().slice(0, 10);
    const number = (days.get(date) ?? 0) + 1;
    days.set(date, number);
    const version = 'V' + date.slice(2).replaceAll('-', '') + '.' + number;
    commits.set(sha, { date, version, subject, body, order: commits.size });
  }
  return commits;
}

function summary(commit, product) {
  const label = product === 'viewer' ? '零件云图' : 'Open Cargo';
  const note = commit.body?.split('|').find(s => s.startsWith(label + '：'));
  if (note) return note.slice(label.length + 1);
  const title = commit.subject.replace(/\s*[（(]#\d+[）)]$/, '');
  return /\p{Script=Han}/u.test(title) ? title : label + '版本更新';
}

export function renderNotes(template, live, commits, product, sha, mode, current) {
  assert.ok(template.includes(marker), '发布日志模板缺少版本列表');
  const previous = live.match(/<ol data-revisions="([a-f0-9,]+)">/);
  const ids = previous ? previous[1].split(',') : [];
  if (!previous) {
    const old = product === 'viewer' ? baseline : 'c854da0eee92befff35c8615d9eb928315b7394c';
    assert.equal(current, old, '无法确认旧版日志，停止发布以免丢失历史');
  } else if (current) {
    assert.equal(ids[0], current, '日志与在线版本不一致');
  }
  assert.ok(commits.has(sha) && commits.has(baseline), '提交不在完整主线');
  if (mode === 'mirror') assert.equal(ids[0], sha, '装柜日志与国际站版本不一致');
  if (mode === 'publish' && ids[0] !== sha) ids.unshift(sha);
  let last = Infinity;
  const rows = ids.map(id => {
    const commit = commits.get(id);
    assert.ok(commit && commit.order > commits.get(baseline).order && commit.order < last,
      '日志含重复、非主线或乱序版本');
    last = commit.order;
    const message = summary(commit, product).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const text = product === 'viewer' ? '<p>' + message + '</p>' : message;
    return '<li><time>' + commit.date + '</time><span>' + commit.version +
      ' <code>' + id.slice(0, 7) + '</code></span>' + text + '</li>';
  });
  return template.replace(marker, () => '<ol data-revisions="' + ids.join(',') + '">\n' + rows.join('\n'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , product, sha, file, previous, mode, current] = process.argv;
  assert.ok(['viewer', 'cargo'].includes(product));
  assert.ok(['publish', 'mirror', 'keep'].includes(mode));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16_000_000 }).trimEnd();
  assert.equal(git('rev-parse', '--is-shallow-repository'), 'false');
  const commits = indexHistory(git('log', '--first-parent', '--reverse',
    '--format=%H%x00%ct%x00%s%x00%(trailers:key=Release-Note,valueonly,separator=%x7C)', 'HEAD'));
  const output = renderNotes(readFileSync(file, 'utf8'), readFileSync(previous, 'utf8'),
    commits, product, sha, mode, current);
  writeFileSync(file, output);
  console.log(product, commits.get(sha).version, sha);
}
