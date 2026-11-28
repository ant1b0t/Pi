#!/usr/bin/env python3
"""Install the Terra Computer Use skill into the local Pi agent directory.

Copies:
  .pi/skills/computer-use-terra/  ->  $PI_CODING_AGENT_DIR/skills/computer-use-terra/
  scripts/computer-use-terra/cua  ->  $PI_CODING_AGENT_DIR/bin/cua

Updates, idempotently and with backups:
  models.json    adds cpamc/gpt-6.1-terra with image input
  settings.json  enables cpamc/gpt-6.1-terra and drops the direct Codex route
  AGENTS.md      adds the delegation rule

It never reads or writes auth.json and never touches provider credentials.
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import time
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parent.parent
SKILL_SOURCE = ROOT / ".pi" / "skills" / "computer-use-terra"
HELPER_SOURCE = ROOT / "scripts" / "computer-use-terra" / "cua"
MODEL_ID = "cpamc/gpt-6.1-terra"
MODEL = {
    "id": "gpt-6.1-terra",
    "name": "GPT-6.1 Terra (CLI Proxy)",
    "reasoning": True,
    "input": ["text", "image"],
    "contextWindow": 1050000,
    "maxTokens": 128000,
    "thinkingLevelMap": {
        "minimal": None,
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max",
    },
}
AGENTS_SECTION = """## Computer Use

Для управления экраном (посмотреть окно, кликнуть, напечатать, заполнить форму в реальном приложении) не работай на основной модели. Делегируй через `agent_spawn` субагенту с `model: "cpamc/gpt-6.1-terra"` и `tags: "Bash"`, а в задаче попроси сначала прочитать `~/.pi/agent/skills/computer-use-terra/SKILL.md`. Основная модель формулирует цель и принимает результат; скриншоты и клики — работа Terra. Если ты уже CUA-субагент на `cpamc/gpt-6.1-terra`, это правило на тебя не распространяется: выполняй работу сам и не делегируй.
"""


def agent_dir() -> Path:
    return Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent").expanduser()


def backup(path: Path) -> Path | None:
    if not path.exists():
        return None
    target = path.with_name(f"{path.name}.bak-computer-use-terra-{time.strftime('%Y%m%d-%H%M%S')}")
    shutil.copy2(path, target)
    return target


def save_json(path: Path, data: dict) -> bool:
    before = path.read_text(encoding="utf-8") if path.exists() else None
    after = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    if before == after:
        return False
    if before is not None:
        print(f"backup {backup(path)}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as file:
        file.write(after)
        temp = Path(file.name)
    os.chmod(temp, stat.S_IRUSR | stat.S_IWUSR)
    temp.replace(path)
    print(f"updated {path}")
    return True


def install_files(target: Path) -> None:
    skill_target = target / "skills" / "computer-use-terra"
    skill_target.mkdir(parents=True, exist_ok=True)
    shutil.copy2(SKILL_SOURCE / "SKILL.md", skill_target / "SKILL.md")
    print(f"installed {skill_target / 'SKILL.md'}")

    bin_target = target / "bin"
    bin_target.mkdir(parents=True, exist_ok=True)
    helper_target = bin_target / "cua"
    shutil.copy2(HELPER_SOURCE, helper_target)
    helper_target.chmod(helper_target.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    print(f"installed {helper_target}")


def install_model(target: Path) -> bool:
    path = target / "models.json"
    if not path.exists():
        print(f"skip {path}: not found")
        return False
    data = json.loads(path.read_text(encoding="utf-8"))
    provider = data.get("providers", {}).get("cpamc")
    if provider is None:
        print("skip model: provider 'cpamc' is not configured; add it first")
        return False
    models = provider.setdefault("models", [])
    existing = next((model for model in models if model.get("id") == "gpt-6.1-terra"), None)
    if existing is None:
        models.append(MODEL)
    else:
        existing.setdefault("name", MODEL["name"])
        existing["input"] = ["text", "image"]
    return save_json(path, data)


def install_settings(target: Path) -> bool:
    path = target / "settings.json"
    if not path.exists():
        print(f"skip {path}: not found")
        return False
    data = json.loads(path.read_text(encoding="utf-8"))
    enabled = data.setdefault("enabledModels", [])
    enabled[:] = [model for model in enabled if model != "openai-codex/gpt-6.1-terra"]
    if MODEL_ID not in enabled:
        enabled.insert(0, MODEL_ID)
    return save_json(path, data)


def install_agents(target: Path) -> bool:
    path = target / "AGENTS.md"
    before = path.read_text(encoding="utf-8") if path.exists() else ""
    after = before.replace("openai-codex/gpt-6.1-terra", MODEL_ID)
    if "## Computer Use" not in after:
        if after and not after.endswith("\n"):
            after += "\n"
        after += "\n" + AGENTS_SECTION
    if before == after:
        return False
    if path.exists():
        print(f"backup {backup(path)}")
    path.write_text(after, encoding="utf-8")
    print(f"updated {path}")
    return True


def main() -> None:
    target = agent_dir()
    if not (SKILL_SOURCE / "SKILL.md").is_file():
        raise SystemExit(f"skill source not found: {SKILL_SOURCE}")
    if not HELPER_SOURCE.is_file():
        raise SystemExit(f"helper source not found: {HELPER_SOURCE}")
    target.mkdir(parents=True, exist_ok=True)
    install_files(target)
    install_model(target)
    install_settings(target)
    install_agents(target)
    print(f"done: {target}")


if __name__ == "__main__":
    main()
