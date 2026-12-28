# Changelog

All notable changes to the Tork VS Code extension are recorded here, newest first.

## 0.3.0

Full support for Tork 0.3.0 value `struct`s, AOT compilation (`--aot` / `tork2c` / `--cc ftlc`), TIR disassembly, and allocation visibility:

- **`struct` syntax & snippets:** Added `struct` and `mutating` highlighting to the TextMate grammar (`syntaxes/tork.tmLanguage.json`), added `struct`, `mutating` and `forbidalloc` (`@forbid(Alloc)`) snippets, and aligned `expectThrows`/`expectApproximatelyEqual` snippet signatures with `Testing`.
- **`.torkrc` schema:** Added `AllocInLoop` (`W1032`) to `schemas/torkrc.schema.json`.
- **AOT builds & TIR disassembly:** Added **Tork: Build AOT** (`tork build --aot`), **Tork: Disassemble TIR** (live-reloading side view for `tork disasm --tir`), **Tork: Doctor (Check Toolchains)**, **Tork: List AOT Targets**, and **Tork: Clean AOT Cache**, plus `tork.aot.*` settings (`backend`, `cc`, `optimizationLevel`, `target`, `reportAlloc`, `externHeader`) and `tork.check.effectsStrict`.
- **Inline allocation auditing:** Added **Tork: Audit AOT Allocations** (`--report=alloc`) surfacing surviving loop heap allocations, boxed `struct` escapes, and large (`> 64 B`) `struct` copies as clickable Problems diagnostics, plus a `$tork-aot` task problem matcher.
- **Build errors in Problems:** syntax errors and `@forbid(Alloc)` violations from `tork build` and `tork build --aot` tasks are clickable (`$tork-syntax`, `$tork-aot-error`).
- **`tork` on `PATH`:** The extension no longer looks for a `tork` inside its own package, which has not had one since 0.2.0.
- **Tasks & status menu:** Added built-in AOT, `--report=alloc`, `--release`, `--effects=strict`, `doctor`, and `cache clean` workspace tasks and refreshed the status bar action menu.

## 0.2.0

First standalone release of Tork for Visual Studio Code at [github.com/tork-lang/tork-vscode](https://github.com/tork-lang/tork-vscode).

- **Universal extension package:** lightweight (~50 KB) platform-independent `.vsix` using `tork` on `PATH` (or `tork.path`) with zero npm runtime dependencies.
- **Language server (`tork lsp`):** diagnostics with related-span evidence, semantic tokens, hover, definitions, completion (including `@` attributes and `@effect`/`@forbid` tags), signature help, references, document highlights, symbols, folding, inlay hints, quick fixes, Fix All, rename, formatting, **Tork: Explain**, and status bar health menu.
- **Debugger (`tork debug --dap`):** conditional breakpoints, hit counts, logpoints, locals, upvalues, stepping, exception stops, and `checkContracts: true` launch option.
- **Test Explorer (`tork test --json`):** automatic test discovery, run/debug profiles, and **Run (Check Contracts)** profile.
- **Inline evaluation (`tork repl --json`):** `Ctrl+Enter` inline results with automatic declaration/import syncing, `Ctrl+Alt+Enter` file evaluation, and session restart.
- **Commands, tasks & schema:** Run, Debug, Test, Check, Lint, Preview Documentation, Disassemble File, Symbolicate Crash Trace, New Package, `$tork`/`$tork-lint` task matchers, and `.torkrc` JSON schema validation.
