"""Checks that the game and API services build and redeploy independently on LuxRail."""

from __future__ import annotations

import json
from fnmatch import fnmatch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(name: str) -> dict:
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


def matches(patterns: list[str], path: str) -> bool:
    for pattern in patterns:
        pat = pattern.lstrip("/")
        if pat.endswith("/**"):
            if path.startswith(pat[:-2]):
                return True
        elif fnmatch(path, pat):
            return True
    return False


GAME = load("luxrail.json")
API = load("luxrail.api.json")


def test_each_service_builds_its_own_dockerfile():
    assert GAME["build"]["dockerfilePath"] == "Dockerfile.game"
    assert API["build"]["dockerfilePath"] == "Dockerfile.api"
    for cfg in (GAME, API):
        assert (ROOT / cfg["build"]["dockerfilePath"]).is_file()


def test_api_stays_a_single_world():
    assert API["deploy"]["numReplicas"] == 1
    assert API["deploy"]["singleton"] is True
    assert API["deploy"]["healthcheckPath"] == "/api/health"


def test_game_health_check_does_not_depend_on_api():
    assert GAME["deploy"]["healthcheckPath"] == "/healthz"


def test_frontend_changes_do_not_redeploy_the_api():
    api = API["build"]["watchPatterns"]
    for path in ["src/App.tsx", "src/game/scenes/MeadowScene.ts", "index.html", "server.ts",
                 "package.json", "package-lock.json", "vite.config.ts", "Dockerfile.game", "luxrail.json"]:
        assert not matches(api, path), path


def test_api_changes_do_not_redeploy_the_game():
    game = GAME["build"]["watchPatterns"]
    for path in ["backend/simulation.py", "requirements.txt", "Dockerfile.api", "luxrail.api.json"]:
        assert not matches(game, path), path


def test_each_service_watches_its_own_build_inputs():
    game = GAME["build"]["watchPatterns"]
    api = API["build"]["watchPatterns"]
    for path in ["src/App.tsx", "index.html", "server.ts", "package.json", "package-lock.json",
                 "tsconfig.json", "vite.config.ts", "Dockerfile.game", ".dockerignore", "luxrail.json"]:
        assert matches(game, path), path
    for path in ["backend/main.py", "backend/stats/writer.py", "backend/stats/migrations/0001_statistics.sql",
                 "requirements.txt", "requirements.lock", "Dockerfile.api",
                 ".dockerignore", "luxrail.api.json"]:
        assert matches(api, path), path


def test_every_file_the_api_image_copies_is_watched():
    copied = []
    for line in (ROOT / "Dockerfile.api").read_text(encoding="utf-8").splitlines():
        if line.startswith("COPY "):
            copied.extend(line.split()[1:-1])
    assert copied == ["requirements.lock", "VERSION", "backend", "deploy/api-start.sh"]
    for path in ["requirements.lock", "VERSION", "backend/x.py", "deploy/api-start.sh"]:
        assert matches(API["build"]["watchPatterns"], path), path
