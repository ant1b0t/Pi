"""Offline RPC smoke: load the installed Pi CLI, never submit a prompt."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
cli = Path(os.environ.get('PI_CLI_PATH') or shutil.which('pi')).resolve()
node = os.environ.get('PI_DEV_NODE') or shutil.which('node')
if int(subprocess.check_output([node, '-p', 'process.versions.node.split(".")[0]'])) < 22:
    versions = Path(os.environ.get('NVM_DIR', Path.home() / '.nvm')) / 'versions/node'
    node = max(versions.glob('v*/bin/node'), key=lambda p: tuple(map(int, p.parents[1].name[1:].split('.'))))

with tempfile.TemporaryDirectory() as tmp:
    cwd = Path(tmp)
    env = {**os.environ, 'PI_OFFLINE': '1', 'PI_TELEMETRY': '0', 'PI_CLI_PATH': str(cli),
           'PI_CODING_AGENT_DIR': str(cwd / 'config'), 'PI_DEV_NODE': str(node)}
    env.pop('PI_AGENT_ALLOWED_TOOLS', None)
    (cwd / 'AGENTS.md').write_text('RETAIN_CONTEXT_SENTINEL')
    probe = cwd / 'probe.ts'
    probe.write_text('''export default function probe(pi) {
      pi.on('session_start', (_, ctx) => console.log('PROBE=' + JSON.stringify({
        active: pi.getActiveTools().sort(),
        context: ctx.getSystemPrompt().includes('RETAIN_CONTEXT_SENTINEL'),
        commands: pi.getCommands().filter(c => c.name.startsWith('skill:')).map(c=>c.name),
      })));
    }''')

    def inspect(command, environment):
        result = subprocess.run([*command, '--mode', 'rpc', '--no-session', '--no-approve', '-e', probe],
                                cwd=cwd, env=environment, input='', text=True, capture_output=True, timeout=15, check=True)
        lines = [line for line in result.stderr.splitlines() if line.startswith('PROBE=')]
        assert len(lines) == 1, 'Pi did not report its loadout'
        return json.loads(lines[0][6:])

    parent = inspect([root / 'scripts/pi-dev.sh'], env)
    assert {'agent_spawn', 'agent_cancel', 'task'} <= set(parent['active'])
    assert 'skill:ponytail' not in parent['commands']
    print('Parent tools OK')
    for tag in ('Read', 'Web', 'Wr', 'Bash', 'Agents'):
        js = '''import {buildPiArgs,resolveToolsParam,resolveExtensions} from './extensions/base/agent-runner.ts';
            const toolList=resolveToolsParam(process.env.TEST_TAG);
            const args=buildPiArgs({task:'unused',sessionFile:'unused',cwd:'.',
              extensions:resolveExtensions(toolList,new URL('./extensions/base/base-agents.ts',import.meta.url).href),toolList});
            console.log(JSON.stringify({args,toolList}));'''
        spec = json.loads(subprocess.check_output(['bun', '-e', js], text=True, cwd=root, env={**env, 'TEST_TAG': tag}))
        args = spec['args']
        # Only resource and tool options: no prompt, session, -p or model invocation.
        options = args[args.index('--no-extensions'):args.index('--thinking')]
        info = inspect([node, cli, *options], {**env, 'PI_AGENT_ALLOWED_TOOLS': ','.join(spec['toolList'])})
        assert info == {'active': sorted(spec['toolList']), 'context': True, 'commands': []}, (tag, info)
        print(tag, ', '.join(info['active']))
