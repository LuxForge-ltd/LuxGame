"""Checks CHANGELOG.md against Pillars standards/changelog.md and the root VERSION."""

from __future__ import annotations

import re
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HEADING = re.compile(r"^## v?(\d+)\.(\d+)\.(\d+) - (\d{4}-\d{2}-\d{2})$")


def parse():
    versions = []
    for line in (ROOT / "CHANGELOG.md").read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            match = HEADING.match(line)
            assert match, f"bad version heading: {line!r}"
            major, minor, patch, day = match.groups()
            versions.append({"version": (int(major), int(minor), int(patch)), "date": date.fromisoformat(day), "changes": 0})
        elif line.startswith("- ") and versions:
            versions[-1]["changes"] += 1
    return versions


def test_changelog_matches_version_and_format():
    versions = parse()
    assert versions, "CHANGELOG.md has no versions"
    current = tuple(int(p) for p in (ROOT / "VERSION").read_text(encoding="utf-8").strip().split("."))
    assert versions[0]["version"] == current, "newest changelog heading must equal VERSION"
    for entry in versions:
        assert entry["changes"] >= 1, f"{entry['version']} has no change lines"
    ordered = [v["version"] for v in versions]
    assert ordered == sorted(ordered, reverse=True), "versions must be newest first"
    dates = [v["date"] for v in versions]
    assert dates == sorted(dates, reverse=True), "dates must be newest first"
