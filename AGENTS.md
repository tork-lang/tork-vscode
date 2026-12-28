# tork-vscode: agent instructions

Official Visual Studio Code extension for [Tork](https://github.com/tork-lang/tork) (`https://tork-lang.org`).

Holds the TextMate syntax grammar (`syntaxes/`), snippets (`snippets/`), `.torkrc` JSON schema (`schemas/`), zero-dependency JSON-RPC language client (`lsp.js` for `tork lsp`), debugger launcher (`tork debug --dap`), Test Explorer (`testing.js` for `tork test --json`), inline evaluation (`repl.js` for `tork repl --json`), and commands/tasks (`commands.js`, `extension.js`).

## Rules

- **R2. Few, useful tests.** Validate JS syntax, JSON/schema integrity, and `.vsix` packaging with `node scripts/check.js` and `./install.sh --no-install`; run full VS Code integration tests with `test/vscode.sh`.
- **R3. Match Tork's specification.** Follow `tork-lang/tork`'s `docs/language/` and `docs/toolchain/` exactly.
- **R4. Original code only.** Zero npm runtime dependencies; handwritten JS/JSON only.
- **R5. Generated files go under `build/`.** Packaging and tests write only under `build/` (gitignored).

## Focus

- Every language feature comes from `tork lsp`, `tork build --aot`, `tork disasm --tir`, `tork doctor`, `tork targets`, `tork cache`, `tork debug --dap`, `tork test --json`, `tork repl --json`, `tork doc`, `tork symbolicate`, and `tork new`.
- No language parsing, type checking, or formatting logic in extension JS code.
- Keep `.vscodeignore` up to date so test fixtures, scripts, and CI workflows are excluded from the published `.vsix`.

## Commands

```sh
node scripts/check.js              # syntax, JSON, manifest & stale-ref validation
./install.sh --no-install          # build universal build/tork-<version>.vsix
./install.sh                       # build and install into VS Code
test/vscode.sh <tork> <electron>   # optional full Electron VS Code session test
```
