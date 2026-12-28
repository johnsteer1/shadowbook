"""Regression tests for scripts/lint-invariants.py guardrails."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any


def _load_lint_invariants() -> Any:
    script_path = Path(__file__).resolve().parents[3] / "scripts" / "lint-invariants.py"
    spec = importlib.util.spec_from_file_location("lint_invariants", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_file_input_patterns_catch_quoted_and_jsx_braces() -> None:
    """Verify lint-invariants catches both quoted and JSX-braced file inputs."""
    mod = _load_lint_invariants()
    patterns = mod.FILE_INPUT_PATTERNS

    violating_samples = [
        '<input type="file" />',
        "<input type='file' />",
        '<input type={"file"} />',
        "<input type={'file'} />",
        "<input type={`file`} />",
    ]
    for sample in violating_samples:
        assert any(pat.search(sample) for pat in patterns), f"Missed violation: {sample}"

    safe_samples = [
        '<input type="text" />',
        '<input type="password" />',
        'type PublicInputType = Exclude<React.HTMLInputTypeAttribute, "file">;',
    ]
    for sample in safe_samples:
        assert not any(pat.search(sample) for pat in patterns), f"False positive: {sample}"
