#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Workflow Phase Extraction.

Extracts step-level content from .phronia/workflow.md and optionally filters
platform-specific blocks.

Platform marker syntax in workflow.md:

    [Claude Code, Cursor, ...]
    agent-capable content
    [/Claude Code, Cursor, ...]

Provides:
    get_phase_index   - Extract the Phase Index section (no --step)
    get_step          - Extract a single step (#### X.X) section
    filter_platform   - Strip platform blocks that don't include the given name
"""

from __future__ import annotations

import re

from .paths import DIR_WORKFLOW, get_repo_root


def _workflow_md_path():
    return get_repo_root() / DIR_WORKFLOW / "workflow.md"

# Match a line that *is* a platform marker: "[A, B, C]" or "[/A, B, C]"
_MARKER_RE = re.compile(r"^\[(/?)([A-Za-z][^\[\]]*)\]\s*$")

# Step heading: "#### 1.0 Title" or "#### 1.0 ..."
_STEP_HEADING_RE = re.compile(r"^####\s+(\d+\.\d+)\b.*$")

# Phase Index starts here; Phase 1/2/3 step bodies follow; ends at Breadcrumbs.
_PHASE_INDEX_HEADING = "## Phase Index"


def _read_workflow() -> str:
    path = _workflow_md_path()
    if not path.exists():
        raise FileNotFoundError(f"workflow.md not found: {path}")
    return path.read_text(encoding="utf-8")


def _parse_marker(line: str) -> tuple[bool, list[str]] | None:
    """Parse a platform marker line.

    Returns:
        (is_closing, [platform_names]) if line is a marker, else None.
    """
    m = _MARKER_RE.match(line)
    if not m:
        return None
    is_closing = m.group(1) == "/"
    names = [p.strip() for p in m.group(2).split(",") if p.strip()]
    return is_closing, names


def get_phase_index() -> str:
    """Return the compact Phase Index summary from workflow.md.

    SessionStart and no-step phase context use this small summary as their
    orientation payload. Detailed Phase 1/2/3 instructions are loaded with
    ``get_step`` on demand. ``[workflow-state:STATUS]`` tag blocks are
    consumed by the per-turn hook, so they're stripped from this output.
    """
    text = _read_workflow()
    lines = text.splitlines()

    start: int | None = None
    end: int | None = None
    for i, line in enumerate(lines):
        stripped = line.strip()
        if start is None and stripped == _PHASE_INDEX_HEADING:
            start = i
            continue
        if start is not None and stripped == "## Phase 1: Plan":
            end = i
            break

    if start is None:
        return ""
    if end is None:
        end = len(lines)

    section = "\n".join(lines[start:end]).rstrip()
    # Strip [workflow-state:STATUS]...[/workflow-state:STATUS] blocks since
    # they're injected separately by inject-workflow-state.py per-turn.
    import re as _re
    tag_re = _re.compile(
        r"\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n.*?\n\s*\[/workflow-state:\1\]\n?",
        _re.DOTALL,
    )
    return tag_re.sub("", section).rstrip() + "\n"


def get_step(step_id: str) -> str:
    """Return the `#### X.X` section matching step_id (header + body).

    Body ends at the next `####` or `---` or `##` heading (whichever comes first).
    """
    text = _read_workflow()
    lines = text.splitlines()

    start: int | None = None
    for i, line in enumerate(lines):
        m = _STEP_HEADING_RE.match(line)
        if m and m.group(1) == step_id:
            start = i
            break
    if start is None:
        return ""

    end: int = len(lines)
    for j in range(start + 1, len(lines)):
        line = lines[j]
        if line.startswith("#### "):
            end = j
            break
        if line.startswith("## "):
            end = j
            break
        # Horizontal rule at column 0
        if line.strip() == "---":
            end = j
            break

    return "\n".join(lines[start:end]).rstrip() + "\n"


def _platform_matches(platform: str, block_names: list[str]) -> bool:
    """Case-insensitive fuzzy match: accept 'cursor', 'Cursor', 'claude-code', 'Claude Code'."""
    needle = platform.lower().replace("-", "").replace("_", "").replace(" ", "")
    for name in block_names:
        hay = name.lower().replace("-", "").replace("_", "").replace(" ", "")
        if needle == hay:
            return True
    return False


_PLATFORM_MARKER_LABELS: dict[str, str] = {
    # workflow.md marker blocks label platforms with their product names, but
    # every caller passes the stable id instead (`--platform {{CLI_FLAG}}` in
    # the start / continue commands). `_platform_matches` only strips
    # punctuation, so an id that is not its label-minus-spaces never matches and
    # `filter_platform` drops the block WITHOUT error — the section just comes
    # back empty. Four platforms shipped that way before this table existed.
    #
    # Add an entry whenever a platform's id is not its marker label with the
    # separators removed. `test/registry-invariants.test.ts` asserts every
    # registry id keeps a non-empty routing section, so a missing entry fails
    # there rather than silently blanking that platform's routing.
    "claude": "Claude Code",
    "kimi": "Kimi Code",
    "omp": "Oh My Pi",
    # Retained for product-label blocks. Dispatch routing for dsh bypasses
    # this table and resolves to `dsh-sub-agent` / `dsh-inline` below.
    "dsh": "DeepSeek Harness",
}

# Platforms whose dispatch path is split into a native sub-agent mode and an
# inline fallback. The tuple is (fallback mode for malformed values, whether
# the config section is nested under `platforms:`). Codex reads the top-level
# `codex.dispatch_mode`; dsh reads `platforms.dsh.dispatch_mode`.
_SUBAGENT_DISPATCH_PLATFORMS: dict[str, tuple[str, bool]] = {
    "codex": ("inline", False),
    "dsh": ("auto", True),
}


def _resolve_dispatch_mode(
    platform: str,
    config: dict,
    invalid_fallback: str,
    *,
    nested: bool = False,
) -> str:
    """Resolve ``auto | sub-agent | inline`` for a dispatch-capable platform.

    ``auto`` is the default and ``sub-agent`` is a backwards-compatible alias;
    both mean native sub-agent dispatch. ``inline`` keeps the work in the main
    session. Malformed or unknown values fall back to ``invalid_fallback``
    without raising. The CLI-facing parser in ``common/config.py`` owns the
    warning for invalid values; this renderer can run in normal output flows.
    """
    if not isinstance(config, dict):
        return invalid_fallback
    if nested:
        platforms = config.get("platforms")
        if platforms is not None and not isinstance(platforms, dict):
            return invalid_fallback
        section = platforms.get(platform) if isinstance(platforms, dict) else None
    else:
        section = config.get(platform)
    if section is None:
        return "auto"
    if not isinstance(section, dict):
        return invalid_fallback
    raw = section.get("dispatch_mode", "auto")
    mode = str(raw).strip().lower()
    if mode == "inline":
        return "inline"
    if mode in ("auto", "sub-agent"):
        return "auto"
    return invalid_fallback


def resolve_effective_platform(platform: str, config: dict) -> str:
    """Map a platform id to its dispatch-mode-namespaced virtual name.

    Codex and dsh both support a native sub-agent path with an inline
    fallback. ``resolve_effective_platform("codex", ...)`` returns
    ``"codex-sub-agent"`` by default or ``"codex-inline"`` when explicitly
    configured; dsh returns ``"dsh-sub-agent"`` / ``"dsh-inline"`` under the
    same rules. ``sub-agent`` remains an alias for ``auto``.
    ``filter_platform`` then surfaces blocks whose marker lists include the
    namespaced name.

    Invalid explicit values fall back per platform (codex to inline, dsh to
    auto) rather than crashing. This renderer deliberately does not warn
    because it can run in normal CLI output flows; the CLI-facing parsers do.

    Other platforms whose marker label differs from their id resolve through
    ``_PLATFORM_MARKER_LABELS``. Everything else is returned unchanged.
    """
    platform_id = platform.strip().lower()
    if platform_id in _SUBAGENT_DISPATCH_PLATFORMS:
        invalid_fallback, nested = _SUBAGENT_DISPATCH_PLATFORMS[platform_id]
        mode = _resolve_dispatch_mode(
            platform_id,
            config,
            invalid_fallback,
            nested=nested,
        )
        return (
            f"{platform_id}-sub-agent" if mode == "auto" else f"{platform_id}-inline"
        )

    label = _PLATFORM_MARKER_LABELS.get(platform_id)
    if label:
        return label
    return platform


def filter_platform(content: str, platform: str) -> str:
    """Keep lines outside any `[...]` block + lines inside blocks that include platform.

    Marker lines themselves are dropped from the output.
    """
    lines = content.splitlines()
    out: list[str] = []

    in_block = False
    keep_block = False

    for line in lines:
        marker = _parse_marker(line)
        if marker is not None:
            is_closing, names = marker
            if not is_closing:
                in_block = True
                keep_block = _platform_matches(platform, names)
            else:
                in_block = False
                keep_block = False
            continue  # drop the marker line itself

        if in_block:
            if keep_block:
                out.append(line)
            continue
        out.append(line)

    # Collapse runs of 3+ blank lines that may arise from dropped markers
    collapsed: list[str] = []
    blank_run = 0
    for line in out:
        if line.strip() == "":
            blank_run += 1
            if blank_run <= 2:
                collapsed.append(line)
        else:
            blank_run = 0
            collapsed.append(line)

    return "\n".join(collapsed).rstrip() + "\n"
