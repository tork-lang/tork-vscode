# Changelog

All notable changes to the Tork VS Code extension are recorded here, newest first.

## 0.2.0

First standalone release of Tork for Visual Studio Code at [github.com/tork-lang/tork-vscode](https://github.com/tork-lang/tork-vscode).

- **Universal extension package:** lightweight (~50 KB) platform-independent `.vsix` using `tork` on `PATH` (or `tork.path`) with zero npm runtime dependencies.
- **Language server (`tork lsp`):** diagnostics with related-span evidence, semantic tokens, hover, definitions, completion (including `@` attributes and `@effect`/`@forbid` tags), signature help, references, document highlights, symbols, folding, inlay hints, quick fixes, Fix All, rename, formatting, **Tork: Explain**, and status bar health menu.
- **Debugger (`tork debug --dap`):** conditional breakpoints, hit counts, logpoints, locals, upvalues, stepping, exception stops, and `checkContracts: true` launch option.
- **Test Explorer (`tork test --json`):** automatic test discovery, run/debug profiles, and **Run (Check Contracts)** profile.
- **Inline evaluation (`tork repl --json`):** `Ctrl+Enter` inline results with automatic declaration/import syncing, `Ctrl+Alt+Enter` file evaluation, and session restart.
- **Commands, tasks & schema:** Run, Debug, Test, Check, Lint, Preview Documentation, Disassemble File, Symbolicate Crash Trace, New Package, `$tork`/`$tork-lint` task matchers, and `.torkrc` JSON schema validation.
