import contextlib
import io
from pathlib import Path
import re
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

module = runpy.run_path(str(Path(__file__).with_name('cargo-release-diagnostics.py')))
main = module['main']
inspect = module['inspect']


class FailedReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.stage = root / module['LEGACY']
        (self.stage / 'dist').mkdir(parents=True)
        (self.stage / 'dist/index.js').write_text('code')
        (self.stage / 'package.json').write_text('{}')
        backup = root / 'backups'
        backup.mkdir()
        patched = patch.dict(main.__globals__, RELEASE=root, BACKUP=backup, active=lambda: {'site': 'live'})
        patched.start()
        self.addCleanup(patched.stop)

    def test_probe(self):
        stage = self.stage.parent / module['RESTORE']
        probe = stage / '.exchange-probe-a'
        probe.mkdir(parents=True)
        (probe / 'value').write_bytes(b'a')
        module['scan'](stage)
        (probe / 'value').write_bytes(b'b')
        with self.assertRaises(ValueError):
            module['scan'](stage)

    def test_unknown(self):
        (self.stage / 'dist/.env').write_text('test')
        with self.assertRaises(ValueError):
            inspect(module['LEGACY'])

    @unittest.skipUnless(sys.platform == 'linux', '需要 Linux 安全删除')
    def test_plan(self):
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            main('')
            self.assertTrue(self.stage.exists())
            plan = re.search('plan=([a-f0-9]+)', log.getvalue())[1]
            (self.stage / 'dist/index.js').write_text('changed')
            with self.assertRaises(ValueError):
                main(plan)
            (self.stage / 'dist/index.js').write_text('code')
            main(plan)
            self.assertFalse(self.stage.exists())
            self.assertTrue((self.stage.parent / 'backups').exists())


if __name__ == '__main__':
    unittest.main()
