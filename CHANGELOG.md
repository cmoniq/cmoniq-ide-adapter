# Changelog

All notable changes to `@cmoniq/cmoniq-ide-adapter` are documented in this file.

## 0.2.0 - 2026-12-21

### Added

- Canonical hook event and action adapters across OpenCode, Claude Code, Codex (CLI and desktop), and Antigravity (`AGENTIC_IDES`).
- Plugin-slot installer and inspector (`cmoniq-ide-adapter`) across all four agentic IDEs without mutating existing IDE settings.
- Worktree-attributed `changedPaths` tracking on `tool.after` events and IDE host worktree port integration.
- Multi-IDE `ide-adapter settings` CLI (`plan`, `approve`, `status`, `adopt`) with session-start re-apply and lock protection.
- Public Tier 3 library kit (`README.md`, `llms.txt`, and `assets/cmoniq-wordmark.svg`).

### Changed

- Unified configuration and state root resolution through `@cmoniq/cmoniq-config`.
- Unsupported IDE actions are never silently faked; the adapter reports the action name and IDE back to the requesting tool.
- Session worktree creation is delegated to the host port rather than performed directly by the adapter.

### Fixed

- Safe `--help` exit-0 handling on `ide-adapter` CLI without side effects.
- Classified Codex desktop app-generated suggestion prompts with `origin: "program"`.
- Normalized Antigravity MCP tool calls and WSL/Windows paths, and logged fail-open hook failures cleanly.
