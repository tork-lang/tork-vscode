# Tork for Visual Studio Code

Official Visual Studio Code extension for the [Tork](https://tork-lang.org) programming language.

Every language, AOT compilation, debugging, testing, and evaluation feature comes directly from the `tork` CLI (`tork lsp`, `tork build --aot`, `tork disasm --tir`, `tork debug --dap`, `tork test --json`, `tork repl --json`) with zero npm runtime dependencies.

## Requirements

Install the `tork` CLI (0.3.0 or later) from [tork-lang/tork](https://github.com/tork-lang/tork):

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

- **Syntax highlighting & semantic tokens.** Full TextMate grammar for `.tork` files and `Package.tork` (keywords, `struct` value types, operators, `42i` integer literals, nested string interpolation, `///` doc comments, safety attributes `@pure`/`@bounded`/`@nothrow`, host `effect`/`@effect`/`@forbid`, and `@requires`/`@ensures` contracts), layered with live semantic tokens from `tork lsp` (including distinct `struct` tokens and byte-size hover info).
- **AOT compilation & TIR inspection (`tork build --aot` / `tork2c`).** Build native executables and packages directly from VS Code with configurable `--backend c` (`tork2c`), `--cc` (platform C99 or `ftlc`), `-O`, `--target`, and `--extern-header`. On Windows, Tork can't build AOT executables yet. Inspect specialized TIR live side-by-side with **Tork: Disassemble TIR** (`tork disasm --tir`).
- **Inline AOT allocation auditing (`--report=alloc`).** Run **Tork: Audit AOT Allocations** to surface surviving loop heap allocations, boxed `struct` escapes, and large (`> 64 B`) `struct` copies as clickable editor & Problems diagnostics (`$tork-aot`), alongside opt-in `AllocInLoop` (`W1032`) lint validation in `.torkrc`.
- **Language server (`tork lsp`).** Real-time type-checker and lint diagnostics with related-span evidence, hover types and docs (including `struct` byte size and `Alloc` inference), go-to-definition, `@` attribute and `@effect(...)` completions, signature help, find references, document highlights, outline & workspace symbols, folding, inlay hints, rename, formatting, quick fixes, **Tork: Fix All** (`source.fixAll.tork`), and **Tork: Explain**. See the [LSP guide](https://tork-lang.org/docs/0.3.0/toolchain/editors.html).
- **Integrated debugger (`tork debug --dap`).** Breakpoints with conditions, hit counts, and logpoints, stepping, pause, locals, upvalues, variable editing, watch evaluation, exception breakpoints, and optional `checkContracts: true` runtime contract assertions. See the [Debugger guide](https://tork-lang.org/docs/0.3.0/toolchain/debug.html).
- **Test Explorer (`tork test --json`).** Discovers `test("...")` suites across `Tests/` / `tests/` folders, runs them from their package root (including a **Run (Check Contracts)** profile for `--check-contracts`), and debugs individual tests.
- **Inline REPL evaluation (`tork repl --json`).** Press `Ctrl+Enter` to evaluate a selection, top-level declaration, or line inline (`⇒ value` or `⚠ error`), `Ctrl+Alt+Enter` to evaluate the whole file, and `Escape` to clear results. Changed declarations and imports are synchronized automatically.
- **Commands & tasks.** Run File, Debug File, Run Tests in File, Check Workspace, Lint Workspace, Build AOT, Audit AOT Allocations, Disassemble File, Disassemble TIR, Doctor (Check Toolchains), List AOT Targets, Clean AOT Cache, Preview Documentation (`tork doc`), Symbolicate Crash Trace (`tork symbolicate`), and New Package (`tork new`), plus `tork` workspace tasks with `$tork`, `$tork-syntax`, `$tork-lint`, `$tork-aot`, and `$tork-aot-error` problem matchers.
- **`.torkrc` JSON schema.** Autocomplete and validation for `aliases`, `globals`, `lint` rules (including `AllocInLoop` / `W1032`), and `format` settings, with automatic language server reload on save.

## Settings

| Setting | Default | Description |
|---|---|---|
| `tork.path` | `""` | Path to the `tork` executable (defaults to `tork` on `PATH`). |
| `tork.languageServer` | `true` | Enable `tork lsp` for diagnostics, completion, hover, formatting, and quick fixes. |
| `tork.checkContracts` | `false` | Enable `--check-contracts` runtime `@requires`/`@ensures` checks when running, debugging, or testing. |
| `tork.check.effectsStrict` | `false` | Pass `--effects=strict` when running **Tork: Check Workspace**. |
| `tork.disasm.optimizationLevel` | `1` | Optimization level (`0`, `1`, or `2`) used by **Tork: Disassemble File** and **Tork: Disassemble TIR**. |
| `tork.aot.backend` | `"c"` | AOT backend passed via `--backend` (`"c"` selects the portable `tork2c` ISO C99 backend). |
| `tork.aot.cc` | `""` | C compiler passed via `--cc` (`""` for platform default, `"cc"`, `"ftlc"`, or a custom path). |
| `tork.aot.optimizationLevel` | `2` | Optimization level (`0`, `1`, or `2`) used by **Tork: Build AOT** and **Tork: Audit AOT Allocations**. |
| `tork.aot.target` | `""` | Optional canonical target profile passed via `--target` (empty uses host native). |
| `tork.aot.reportAlloc` | `false` | Pass `--report=alloc` during **Tork: Build AOT**. |
| `tork.aot.externHeader` | `""` | Optional C host header path passed via `--extern-header` to AOT builds and TIR disassembly. |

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
