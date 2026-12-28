// The Tork extension: syntax highlighting (syntaxes/), the language server
// `tork lsp` (lsp.js, docs/toolchain/lsp.md), the debug adapter
// `tork debug --dap` (docs/toolchain/debug.md), the Test Explorer (testing.js,
// docs/toolchain/test.md), inline evaluation in `tork repl --json` (repl.js,
// docs/toolchain/repl.md), the documentation preview, disassembly, Explain,
// Fix All, Symbolicate and New Package (commands.js), and commands and tasks
// that run the tork command. Every language feature comes from the tork command.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const lsp = require("./lsp");
const { Tests, rootOf } = require("./testing");
const { Repl } = require("./repl");
const commands = require("./commands");

let client = null;
let bundled = null; // bin/tork in a package built by install.sh, when there is one
let statusBar = null;
let serverState = "stopped";
let serverDetail = "";

// tork.path when set, else the tork the extension was packaged with, else
// tork on PATH.
function torkPath() {
    return vscode.workspace.getConfiguration("tork").get("path") || bundled || "tork";
}

function checkContractsEnabled() {
    return !!vscode.workspace.getConfiguration("tork").get("checkContracts");
}

function findBundled(extensionPath) {
    const exe = path.join(extensionPath, "bin", process.platform === "win32" ? "tork.exe" : "tork");
    if (!fs.existsSync(exe))
        return null;
    try {
        fs.accessSync(exe, fs.constants.X_OK);
    } catch (e) {
        try {
            fs.chmodSync(exe, 0o755); // a package may lose the mode
        } catch (e2) {
            return null;
        }
    }
    return exe;
}

// The commands a `tork` task runs (docs/toolchain/README.md), and the problem
// matchers that read their `error[E1001]: ...` / `--> file:line:col` output.
// package: only in a folder with a Package.tork.
const TASKS = [
    { command: "check", args: [], group: vscode.TaskGroup.Build, matchers: ["$tork"] },
    { command: "check", args: ["--effects=strict"], group: vscode.TaskGroup.Build, matchers: ["$tork"] },
    { command: "lint", args: [], group: vscode.TaskGroup.Build, matchers: ["$tork-lint"] },
    { command: "lint", args: ["--fix"], group: undefined, matchers: ["$tork-lint"] },
    { command: "fmt", args: [], group: undefined, matchers: [] },
    { command: "fmt", args: ["--check"], group: undefined, matchers: [] },
    { command: "test", args: [], group: vscode.TaskGroup.Test, matchers: [] },
    { command: "test", args: ["--check-contracts"], group: vscode.TaskGroup.Test, matchers: [] },
    { command: "build", args: [], group: vscode.TaskGroup.Build, matchers: ["$tork"] },
    { command: "build", args: ["--aot", "-O", "2"], group: vscode.TaskGroup.Build, matchers: ["$tork", "$tork-aot"] },
    { command: "build", args: ["--aot", "-O", "2", "--report=alloc"], group: vscode.TaskGroup.Build, matchers: ["$tork", "$tork-aot"] },
    { command: "build", args: ["--aot", "--release"], group: vscode.TaskGroup.Build, matchers: ["$tork"], package: true },
    { command: "build", args: ["--strip", "--mangle", "--profile", "auto", "--encrypt"], group: vscode.TaskGroup.Build, matchers: ["$tork"], package: true },
    { command: "doctor", args: [], group: undefined, matchers: [] },
    { command: "cache", args: ["clean"], group: undefined, matchers: [] },
    { command: "bench", args: [], group: undefined, matchers: [] },
    { command: "doc", args: [], group: undefined, matchers: [], package: true },
    { command: "run", args: [], group: undefined, matchers: [], package: true }
];

const sameArgs = (a, b) => (a || []).join(" ") === (b || []).join(" ");

function task(def, folder) {
    const known = TASKS.find((t) => t.command === def.command && sameArgs(t.args, def.args)) ||
        TASKS.find((t) => t.command === def.command);
    const args = [def.command, ...(def.args || [])];
    const t = new vscode.Task(def, folder || vscode.TaskScope.Workspace, args.join(" "), "tork",
        new vscode.ProcessExecution(torkPath(), args, folder ? { cwd: folder.uri.fsPath } : undefined),
        known ? known.matchers : ["$tork"]);
    if (known && known.group)
        t.group = known.group;
    return t;
}

const taskProvider = {
    provideTasks() {
        const folders = vscode.workspace.workspaceFolders || [];
        return folders.flatMap((f) => TASKS
            .filter((t) => !t.package || fs.existsSync(path.join(f.uri.fsPath, "Package.tork")))
            .map((t) => task({ type: "tork", command: t.command, args: t.args }, f)));
    },
    resolveTask(t) {
        return t.definition.command ? task(t.definition, t.scope && t.scope.uri ? t.scope : undefined) : undefined;
    }
};

// Saves an open dirty buffer for uri when invoked from Explorer or title bar.
async function saveIfOpen(uri) {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (doc && doc.isDirty)
        await doc.save();
}

// The active .tork file, saved.
async function activeFile() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== "tork") {
        vscode.window.showErrorMessage("Open a .tork file first.");
        return null;
    }
    if (editor.document.isDirty)
        await editor.document.save();
    return editor.document.uri;
}

// Package root when file lives under a Package.tork, else its own directory.
function debugCwd(file) {
    const root = rootOf(file);
    return fs.existsSync(path.join(root, "Package.tork")) ? root : path.dirname(file);
}

let terminal = null;

function quoteArg(s) {
    if (/^[\w@%+=:,./-]+$/.test(s))
        return s;
    if (process.platform === "win32")
        return '"' + s.replace(/"/g, '\\"') + '"';
    return "'" + s.replace(/'/g, "'\\''") + "'";
}

function runInTerminal(args, cwd) {
    if (!terminal || terminal.exitStatus !== undefined)
        terminal = vscode.window.createTerminal({ name: "Tork", cwd });
    terminal.show(true);
    const cmd = [torkPath(), ...args].map(quoteArg).join(" ");
    if (!cwd) {
        terminal.sendText(cmd);
    } else if (process.platform === "win32") {
        terminal.sendText("cd " + quoteArg(cwd) + "; " + cmd);
    } else {
        terminal.sendText("cd " + quoteArg(cwd) + " && " + cmd);
    }
}

function folderOf(uri) {
    const active = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
    const f = active && vscode.workspace.getWorkspaceFolder(active);
    return f || (vscode.workspace.workspaceFolders || [])[0];
}

function updateStatusBar() {
    if (!statusBar)
        return;
    const editor = vscode.window.activeTextEditor;
    const isTork = editor && editor.document.languageId === "tork";
    if (!isTork && serverState !== "error") {
        statusBar.hide();
        return;
    }
    statusBar.backgroundColor = undefined;
    if (serverState === "starting") {
        statusBar.text = "$(sync~spin) Tork";
        statusBar.tooltip = "Tork language server is starting… (click for actions)";
    } else if (serverState === "ready") {
        statusBar.text = "$(check) Tork";
        statusBar.tooltip = "Tork language server running (click for actions)";
    } else if (serverState === "disabled") {
        statusBar.text = "$(circle-slash) Tork";
        statusBar.tooltip = "Tork language server disabled via tork.languageServer (click for actions)";
    } else if (serverState === "error") {
        statusBar.text = "$(warning) Tork";
        statusBar.tooltip = "Tork language server error: " + (serverDetail || "stopped") + " (click for actions)";
        statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
        statusBar.text = "$(circle-outline) Tork";
        statusBar.tooltip = "Tork language server stopped (click for actions)";
    }
    statusBar.show();
}

function setServerState(state, detail) {
    serverState = state;
    serverDetail = detail || "";
    updateStatusBar();
}

// The language server, when tork.languageServer is not false.
function startServer(output) {
    if (vscode.workspace.getConfiguration("tork").get("languageServer") !== false) {
        setServerState("starting");
        client = lsp.start(torkPath(), output, setServerState);
    } else {
        setServerState("disabled");
    }
}

async function stopServer() {
    if (client) {
        const c = client;
        client = null;
        await c.stop();
    }
    setServerState("stopped");
}

function activate(context) {
    const output = vscode.window.createOutputChannel("Tork");
    bundled = findBundled(context.extensionPath);
    statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBar.command = "tork.statusMenu";
    context.subscriptions.push(
        output,
        statusBar,
        vscode.window.onDidChangeActiveTextEditor(() => updateStatusBar()),
        vscode.debug.registerDebugAdapterDescriptorFactory("tork", {
            createDebugAdapterDescriptor() {
                return new vscode.DebugAdapterExecutable(torkPath(), ["debug", "--dap"]);
            }
        }),
        vscode.tasks.registerTaskProvider("tork", taskProvider),
        vscode.commands.registerCommand("tork.restartServer", async () => {
            await stopServer();
            startServer(output);
        }),
        vscode.commands.registerCommand("tork.statusMenu", async () => {
            const pick = await vscode.window.showQuickPick([
                { label: "$(refresh) Restart Language Server", cmd: "tork.restartServer" },
                { label: "$(check-all) Check Workspace", cmd: "tork.check" },
                { label: "$(checklist) Lint Workspace", cmd: "tork.lint" },
                { label: "$(package) Build AOT", cmd: "tork.buildAot" },
                { label: "$(pulse) Audit AOT Allocations", cmd: "tork.auditAlloc" },
                { label: "$(symbol-operator) Disassemble TIR", cmd: "tork.disasmTir" },
                { label: "$(lightbulb) Explain at Cursor", cmd: "tork.explain" },
                { label: "$(debug-restart) Restart REPL", cmd: "tork.restartRepl" },
                { label: "$(tools) Doctor (Check Toolchains)", cmd: "tork.doctor" },
                { label: "$(trash) Clean AOT Cache", cmd: "tork.cacheClean" },
                { label: "$(shield) Symbolicate Crash Trace...", cmd: "tork.symbolicate" },
                { label: "$(output) Show Tork Output", action: () => output.show(true) }
            ], { placeHolder: "Tork Actions" });
            if (!pick)
                return;
            if (pick.action)
                pick.action();
            else
                await vscode.commands.executeCommand(pick.cmd);
        }),
        vscode.commands.registerCommand("tork.run", async (uri) => {
            uri = uri instanceof vscode.Uri ? (await saveIfOpen(uri), uri) : await activeFile();
            if (uri) {
                const args = ["run"];
                if (checkContractsEnabled())
                    args.push("--check-contracts");
                args.push(uri.fsPath);
                runInTerminal(args, path.dirname(uri.fsPath));
            }
        }),
        vscode.commands.registerCommand("tork.debug", async (uri) => {
            uri = uri instanceof vscode.Uri ? (await saveIfOpen(uri), uri) : await activeFile();
            if (uri) {
                const config = {
                    type: "tork", request: "launch", name: "Debug " + path.basename(uri.fsPath),
                    program: uri.fsPath, cwd: debugCwd(uri.fsPath)
                };
                if (checkContractsEnabled())
                    config.checkContracts = true;
                vscode.debug.startDebugging(folderOf(uri), config);
            }
        }),
        vscode.commands.registerCommand("tork.test", async (uri) => {
            uri = uri instanceof vscode.Uri ? (await saveIfOpen(uri), uri) : await activeFile();
            if (uri) {
                // From its package, so it can import the package's targets.
                const root = rootOf(uri.fsPath);
                const args = ["test"];
                if (checkContractsEnabled())
                    args.push("--check-contracts");
                args.push(path.relative(root, uri.fsPath));
                runInTerminal(args, root);
            }
        }),
        vscode.commands.registerCommand("tork.check", () => {
            const strict = !!vscode.workspace.getConfiguration("tork").get("check.effectsStrict");
            return vscode.tasks.executeTask(task({ type: "tork", command: "check", args: strict ? ["--effects=strict"] : [] }, folderOf()));
        }),
        vscode.commands.registerCommand("tork.lint", () =>
            vscode.tasks.executeTask(task({ type: "tork", command: "lint" }, folderOf()))),
        vscode.commands.registerCommand("tork.buildAot", async (uri) => {
            const cfg = vscode.workspace.getConfiguration("tork");
            const folder = folderOf(uri instanceof vscode.Uri ? uri : undefined);
            const hasPkg = folder && fs.existsSync(path.join(folder.uri.fsPath, "Package.tork"));
            if (!(uri instanceof vscode.Uri) && hasPkg) {
                const args = commands.aotBuildArgs(cfg, folder.uri.fsPath).slice(1);
                return vscode.tasks.executeTask(task({ type: "tork", command: "build", args }, folder));
            }
            uri = uri instanceof vscode.Uri ? (await saveIfOpen(uri), uri) : await activeFile();
            if (!uri)
                return;
            const cwd = path.dirname(uri.fsPath);
            const outDir = path.join(cwd, "build");
            fs.mkdirSync(outDir, { recursive: true });
            const stem = path.basename(uri.fsPath, ".tork");
            const outPath = path.join(outDir, stem + (process.platform === "win32" ? ".exe" : ""));
            const args = [...commands.aotBuildArgs(cfg, cwd).slice(1), uri.fsPath, "-o", outPath];
            const t = new vscode.Task(
                { type: "tork", command: "build", args },
                folder || vscode.TaskScope.Workspace,
                "build " + args.join(" "),
                "tork",
                new vscode.ProcessExecution(torkPath(), ["build", ...args], { cwd }),
                ["$tork", "$tork-aot"]
            );
            t.group = vscode.TaskGroup.Build;
            return vscode.tasks.executeTask(t);
        })
    );
    commands.register(context, torkPath, () => client, output);
    const repl = new Repl(context, torkPath);
    let tests = null;
    if (vscode.tests && vscode.tests.createTestController) {
        tests = new Tests(context, torkPath, output);
        tests.discoverAll();
    }
    startServer(output);
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("tork.path") || e.affectsConfiguration("tork.languageServer"))
            vscode.commands.executeCommand("tork.restartServer");
        if (e.affectsConfiguration("tork.path")) {
            repl.restart();
            if (tests)
                tests.discoverAll();
        }
    }));
    // For tests/toolchain/vscode/session.js.
    return { tests, repl, client: () => client, statusBar };
}

async function deactivate() {
    await stopServer();
}

module.exports = { activate, deactivate };
