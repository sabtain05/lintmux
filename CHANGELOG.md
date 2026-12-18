# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-17

### Added
- Zero-dependency `DiagnosticHub` core engine with Pull Provider API, Indie Push API, and decoupled Reporter/Consumer API.
- `ProcessManager` with `uniqueKey` process cancellation, timeout guards, `AbortSignal` support, and local `node_modules/.bin` binary resolution.
- Built-in auto-detecting providers and parsers for `tsc`, `eslint`, and `biome`, plus `createCommandProvider` factory for custom tools.
- Cross-tool diagnostic normalization, ANSI stripping, and deterministic deduplication with severity preservation.
- Five output reporters: `agent` (ultra-compact LLM JSON), `pretty` (grouped terminal output), `json`, `sarif` (SARIF 2.1.0), and `github` (GitHub Actions annotations).
- Zero-dependency native stdio MCP server (`--mcp`) exposing `lintmux_check`, `lintmux_detect`, and `lintmux_status`.
- CLI (`lintmux check`, `lintmux detect`, `lintmux --mcp`) with `--agent`, `--watch`, `--providers`, `--format`, `--timeout`, `--debounce`, `--fail-on-warning`, and `--no-dedupe`.
- Dual ESM and CommonJS builds with full TypeScript declarations (`.d.ts`).
