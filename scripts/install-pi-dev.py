#!/usr/bin/env python3
"""Install the checked-out Pi extensions and routes. Preview unless --apply is given."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
home = Path.home() / '.pi'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--apply', action='store_true')
parser.add_argument('--projects', type=Path, help='Also sync existing ignored tiers in direct sibling repositories')
args = parser.parse_args()


def load(path):
    if path.is_symlink():
        raise ValueError(f'Symlink: {path}')
    value = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
    if not isinstance(value, dict):
        raise ValueError(f'Expected an object: {path}')
    return value


routes = load(root / '.pi/model-tiers.json')
changes = {}


def plan(path, value):
    if load(path) != value:
        changes[path] = json.dumps(value, ensure_ascii=False, indent=2) + '\n'


settings_path = home / 'agent/settings.json'
settings = load(settings_path)
extensions = settings.setdefault('extensions', [])
for rel in ['base/base-tools.ts', 'base/base-agents.ts', 'examples/caveman.ts']:
    path = root / 'extensions' / rel
    if not path.is_file():
        raise FileNotFoundError(path)
    if not any(Path(item).expanduser() == path for item in extensions):
        if any(item.endswith('/extensions/' + rel) and not item.startswith('-') for item in extensions):
            raise ValueError(f'Another checkout already provides {rel}; resolve the path first')
        extensions.append(str(path))
for i, pkg in enumerate(settings.get('packages', [])):
    entry = {'source': pkg} if isinstance(pkg, str) else pkg
    if entry['source'].split('@')[0] == 'git:github.com/DietrichGebert/ponytail':
        settings['packages'][i] = {**entry, 'extensions': [], 'skills': [
            f'skills/ponytail-{name}/SKILL.md' for name in ('review', 'audit', 'debt', 'help')]}
if settings.get('enabledModels'):
    old = {'cpamc/deepseek-v4.1-flash', 'cpamc/deepseek-4.1-flash', 'opencode-go/deepseek-v4-pro'}
    enabled = [m for m in settings['enabledModels'] if m not in old or m == f"{settings.get('defaultProvider')}/{settings.get('defaultModel')}"]
    settings['enabledModels'] = list(dict.fromkeys(enabled + [routes[k]['model'] for k in ('low', 'medium', 'high', 'advisor')] + routes['additionalModels']))
plan(settings_path, settings)
tiers_path = home / 'model-tiers.json'
plan(tiers_path, {**load(tiers_path), **routes})
if args.projects:
    for repo in sorted(args.projects.expanduser().resolve().iterdir()):
        path = repo / '.pi/model-tiers.json'
        if repo == root or repo.is_symlink() or not (repo / '.git').is_dir() or not path.is_file():
            continue
        git = ['git', '-C', str(repo)]
        rel = str(path.relative_to(repo))
        if (path.parent.is_symlink() or path.is_symlink() or
                subprocess.check_output(git + ['status', '--porcelain', '--', rel]) or
                subprocess.run(git + ['check-ignore', '-q', '--', rel]).returncode != 0):
            print('Skip non-local or modified config:', path)
            continue
        plan(path, {**load(path), **routes})
for path in changes:
    print('Update' if args.apply else 'Would update', path)
if not changes:
    print('Already configured')
if args.apply and changes:
    backup_root = home / 'agent/backups'
    backup_root.mkdir(parents=True, exist_ok=True)
    backup = Path(tempfile.mkdtemp(prefix='pi-dev-', dir=backup_root))
    print('Backup:', backup)
    for i, path in enumerate(changes):
        if path.exists():
            shutil.copy2(path, backup / str(i))
    (backup / 'paths.json').write_text(json.dumps(list(map(str, changes)), indent=2))
    for path, text in changes.items():
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, delete=False) as out:
            out.write(text)
        os.replace(out.name, path)
