import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

import openit_cn_retention as policy
from openit_cn_resume import verified_revision


class ResumeTest(unittest.TestCase):
    def test_only_accept_finalization_failure(self):
        sha = 'a' * 40
        run = dict(id=42, head_sha=sha, path='.github/workflows/deploy-cn.yml', head_branch='main',
                   event='workflow_run', run_attempt=1, conclusion='failure')
        job = dict(name='deploy', run_id=42, head_sha=sha, run_attempt=1, conclusion='failure', steps=[
            dict(name='安装并核实国内站版本', conclusion='success'),
            dict(name='公网验收', conclusion='success'),
            dict(name='公网验收后保留当前版和两个回滚版本', conclusion='failure'),
        ])
        jobs = dict(total_count=1, jobs=[job])
        self.assertEqual(verified_revision(run, jobs), sha)
        for change in [dict(id=43), dict(head_sha='b' * 40), dict(run_attempt=2),
                       dict(head_branch='other'), dict(path='other.yml'), dict(event='pull_request')]:
            with self.assertRaises(ValueError):
                verified_revision({**run, **change}, jobs)
        for step in job['steps']:
            original = step['conclusion']
            step['conclusion'] = 'skipped'
            with self.assertRaises(ValueError):
                verified_revision(run, jobs)
            step['conclusion'] = original


class RetentionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.live = self.state / 'dist'
        self.failed = self.state / ('before-' + 'f' * 40)
        self.failed.mkdir()
        self.ids = [c * 40 for c in 'abcdef']
        history = []
        for sha in self.ids[:4]:
            self.install(sha)
            history.insert(0, [sha, policy.fingerprint(self.live)[0]])
        (self.state / 'accepted.json').write_text(json.dumps(history))

    def backup(self, sha):
        return self.state / ('before-' + sha)

    def install(self, sha):
        if self.live.exists():
            self.live.rename(self.backup(sha))
        (self.live / 'public').mkdir(parents=True)
        (self.live / 'index.js').write_text('app')
        (self.live / 'public/cn-release.txt').write_text(sha)
        (self.state / 'deployed-sha').write_text(sha)

    @unittest.skipUnless(os.name == "posix", "需要 Linux 安全删除支持")
    def test_accept_and_retry(self):
        a, b, c, d, e, _ = self.ids
        policy.retain(self.state, self.live, d, False)
        self.assertTrue(self.backup(b).exists())
        for sha in (d, d, e):
            if sha == e:
                self.install(e)
            policy.retain(self.state, self.live, sha, True)
        self.assertEqual(set(self.state.glob('before-*')),
                         {self.backup(e), self.backup(d), self.failed})
        self.assertEqual([x[0] for x in json.loads((self.state / 'accepted.json').read_text())],
                         [e, d, c])

    def test_refuse_unverified(self):
        a, b, c, d, e, _ = self.ids
        with self.assertRaises(RuntimeError):
            policy.retain(self.state, self.live, a, True)
        self.install(e)
        with self.assertRaises(RuntimeError):
            policy.retain(self.state, self.live, e, False)
        for name in (b, d):
            extra = self.backup(name) / 'public/unknown'
            extra.write_text('extra')
            with self.assertRaises(RuntimeError):
                policy.retain(self.state, self.live, e, True)
            extra.unlink()
        self.assertTrue(self.backup(b).exists())

    @unittest.skipUnless(os.name == "posix", "需要符号链接权限")
    def test_link(self):
        _, b, _, d, _, _ = self.ids
        (self.backup(b) / 'public/link').symlink_to(self.live, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            policy.retain(self.state, self.live, d, True)
        self.assertTrue(self.backup(b).exists())

    def test_pin(self):
        path = Path(policy.__file__)
        digest = hashlib.sha256(path.read_bytes().replace(b'\r\n', b'\n')).hexdigest()
        controller = path.with_name('openit-cn.py').read_text(encoding='utf8')
        self.assertIn("check(digest == '" + digest + "')", controller)
        compile(controller, 'openit-cn.py', 'exec')


if __name__ == '__main__':
    unittest.main()
