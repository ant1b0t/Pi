"""Enable image input on existing CPAMC models in the local Pi agent directory."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

OLD_ASTRA = "gpt-6-astra"
ASTRA = "gpt-6.2-astra"
VISION_MODELS = {"gpt-6.2-sol", "gpt-6-luna", ASTRA}


def save_if_changed(path, before, after):
    if before == after:
        return
    path = path.resolve()
    # Replace atomically; the temporary file is private (0600 on POSIX).
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(after, file, indent=2, ensure_ascii=False)
            file.write("\n")
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    print(f"Updated {path}")


def main():
    agent_dir = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent").expanduser()
    models_path = agent_dir / "models.json"
    models_before = models_path.read_text(encoding="utf-8")
    config = json.loads(models_before)
    models = config.get("providers", {}).get("cpamc", {}).get("models", [])
    ids = {model["id"] for model in models}
    if not ids.intersection(VISION_MODELS | {OLD_ASTRA}):
        raise SystemExit(f"No supported CPAMC models in {models_path}")
    for model in models:
        if model["id"] == OLD_ASTRA and ASTRA not in ids:
            model["id"] = ASTRA
        if model["id"] in VISION_MODELS:
            model["input"] = ["text", "image"]

    settings_path = agent_dir / "settings.json"
    settings_before = settings_path.read_text(encoding="utf-8") if settings_path.exists() else None
    if settings_before is not None and any(model["id"] == ASTRA for model in models):
        settings = json.loads(settings_before)
        old, new = f"cpamc/{OLD_ASTRA}", f"cpamc/{ASTRA}"
        enabled = settings.get("enabledModels", [])
        if old in enabled:
            if new not in enabled:
                enabled[enabled.index(old)] = new
            enabled[:] = [model for model in enabled if model != old]
        levels = settings.get("modelThinkingLevels", {})
        if old in levels:
            levels.setdefault(new, levels.pop(old))
        if settings.get("defaultProvider") == "cpamc" and settings.get("defaultModel") == OLD_ASTRA:
            settings["defaultModel"] = ASTRA
    else:
        settings = None

    save_if_changed(models_path, json.loads(models_before), config)
    if settings is not None:
        save_if_changed(settings_path, json.loads(settings_before), settings)


if __name__ == "__main__":
    main()
