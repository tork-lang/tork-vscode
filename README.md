# Tork for Visual Studio Code

Official Visual Studio Code extension for the [Tork](https://tork-lang.org) programming language.

Every language, debugging, testing, and evaluation feature comes directly from the `tork` CLI (`tork lsp`, `tork debug --dap`, `tork test --json`, `tork repl --json`) with zero npm runtime dependencies.

## Requirements

Install the `tork` CLI (0.2.0 or later) from [tork-lang/tork](https://github.com/tork-lang/tork):

**macOS & Linux:**

```sh
curl -fsSL https://raw.githubusercontent.com/tork-lang/tork/main/scripts/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/tork-lang/tork/main/scripts/install.ps1 | iex
```

The extension finds `tork` on your `PATH` automatically, or you can point to a specific binary using the `tork.path` setting.

## Features

- **Syntax highlighting & semantic tokens.** Full TextMate grammar for `.tork` files and `Package.tork` (keywords, operators, `42i` integer literals, nested string interpolation, `///` doc comments, safety attributes `@pure`/`@bounded`/`@nothrow`, host `effect`/`@effect`/`@forbid`, and `@requires`/`@ensures` contracts), layered with live semantic tokens from `tork lsp`.
- **Language server (`tork lsp`).** Real-time type-checker and lint diagnostics with related-span evidence, hover types and docs, go-to-definition, `@` attribute and `@effect(...)` completions, signature help, find references, document highlights, outline & workspace symbols, folding, inlay hints, rename, formatting, quick fixes, **Tork: Fix All** (also on save via `source.fixAll.tork`), and **Tork: Explain** for inspecting inferred types, facts, and dynamic boundaries. See the [LSP guide](https://tork-lang.org/docs/0.2.0/toolchain/editors.html).
- **Integrated debugger (`tork debug --dap`).** Breakpoints with conditions, hit counts, and logpoints, stepping, pause, locals, upvalues, variable editing, watch evaluation, exception breakpoints, and optional `checkContracts: true` runtime contract assertions. See the [Debugger guide](https://tork-lang.org/docs/0.2.0/toolchain/debug.html).
- **Test Explorer (`tork test --json`).** Discovers `test("...")` suites across `Tests/` / `tests/` folders, runs them from their package root (including a **Run (Check Contracts)** profile for `--check-contracts`), and debugs individual tests.
- **Inline REPL evaluation (`tork repl --json`).** Press `Ctrl+Enter` to evaluate a selection, top-level declaration, or line inline (`⇒ value` or `⚠ error`), `Ctrl+Alt+Enter` to evaluate the whole file, and `Escape` to clear results. Changed declarations and imports are synchronized automatically.
- **Commands & tasks.** Run File, Debug File, Run Tests in File, Check Workspace, Lint Workspace, Preview Documentation (`tork doc`), Disassemble File (`tork disasm`), Symbolicate Crash Trace (`tork symbolicate`), and New Package (`tork new`), plus `tork` workspace tasks with `$tork` and `$tork-lint` problem matchers.
- **`.torkrc` JSON schema.** Autocomplete and validation for `aliases`, `globals`, `lint` rules, and `format` settings, with automatic language server reload on save.

## Settings

| Setting | Default | Description |
|---|---|---|
| `tork.path` | `""` | Path to the `tork` executable (defaults to `tork` on `PATH`). |
| `tork.languageServer` | `true` | Enable `tork lsp` for diagnostics, completion, hover, formatting, and quick fixes. |
| `tork.checkContracts` | `false` | Enable `--check-contracts` runtime `@requires`/`@ensures` checks when running, debugging, or testing. |
| `tork.disasm.optimizationLevel` | `1` | Optimization level (`0`, `1`, or `2`) used by **Tork: Disassemble File**. |

## Building from source

Package and install a local `.vsix` (requires Node.js / `npx` and `code` on `PATH`):

```sh
./install.sh
```

Pass `--no-install` to build `build/tork-<version>.vsix` without installing, or open the extension directly in a VS Code development host with `code --extensionDevelopmentPath=.`.

## Links

- Website & documentation: [tork-lang.org](https://tork-lang.org)
- VS Code feature tour: [tork-lang.org/features/vscode.html](https://tork-lang.org/features/vscode.html)
- Core repository: [github.com/tork-lang/tork](https://github.com/tork-lang/tork)
- Issues: [github.com/tork-lang/tork-vscode/issues](https://github.com/tork-lang/tork-vscode/issues)

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
