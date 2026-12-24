"""仅允许补登记本仓库国内站安装、公网验收成功后在保留步骤失败的提交。"""
import json
import re
import sys


def verified_revision(run, jobs):
    sha = run['head_sha']
    if not (re.fullmatch('[0-9a-f]{40}', sha)
            and run['path'] == '.github/workflows/deploy-cn.yml'
            and run['head_branch'] == 'main'
            and run['event'] in ('workflow_run', 'workflow_dispatch')
            and run['run_attempt'] == 1 and run['conclusion'] == 'failure'
            and jobs['total_count'] == 1):
        raise ValueError('不是可补登记的国内站发布记录')
    job, = jobs['jobs']
    steps = {step['name']: step['conclusion'] for step in job['steps']}
    if not (job['run_id'] == run['id'] and job['run_attempt'] == 1
            and job['head_sha'] == sha and job['name'] == 'deploy'
            and job['conclusion'] == 'failure'
            and steps.get('安装并核实国内站版本') == 'success'
            and steps.get('公网验收') == 'success'
            and steps.get('公网验收后保留当前版和两个回滚版本') == 'failure'):
        raise ValueError('上次安装或公网验收证据不完整')
    return sha


if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf8') as run, open(sys.argv[2], encoding='utf8') as jobs:
        print(verified_revision(json.load(run), json.load(jobs)))
