// Commands over the tork command and its language server
// (docs/toolchain/README.md): "Preview Documentation" (`tork doc file.tork`),
// "Disassemble File" (`tork disasm`), "Disassemble TIR" (`tork disasm --tir`),
// "Audit AOT Allocations" (`tork build --aot --report=alloc`), "Doctor"
// (`tork doctor`), "List AOT Targets" (`tork targets`), "Clean AOT Cache"
// (`tork cache clean`), "Explain" (tork/explain, docs/toolchain/lsp.md),
// "Fix All" (source.fixAll.tork), "Symbolicate Crash Trace..."
// (`tork symbolicate`) and "New Package..." (`tork new`).
// Every answer comes from the tork command; this file only shows it.
const vscode = require("vscode");
const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { rootOf } = require("./testing");

function run(tork, args, cwd, input, timeout) {
    return new Promise((resolve) => {
        const proc = cp.execFile(tork, args, { cwd, timeout: timeout || 30000, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
            resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr), error }));
        if (input !== undefined && proc.stdin) {
            proc.stdin.on("error", () => {});
            proc.stdin.end(input);
        }
    });
}

// Resolves optional tork.aot.externHeader relative to baseDir when not absolute.
function resolveExternHeader(cfg, baseDir) {
    const raw = String(cfg.get("aot.externHeader") || "").trim();
    if (!raw)
        return "";
    return path.isAbsolute(raw) ? raw : path.resolve(baseDir || process.cwd(), raw);
}

// Builds CLI arguments for `tork build --aot` from tork.aot.* settings.
function aotBuildArgs(cfg, baseDir, opts) {
    const o = opts || {};
    const args = ["build", "--aot"];
    const backend = String(cfg.get("aot.backend") || "c").trim();
    if (backend)
        args.push("--backend", backend);
    const cc = String(cfg.get("aot.cc") || "").trim();
    if (cc && !o.skipCc)
        args.push("--cc", cc);
    const level = cfg.get("aot.optimizationLevel", 2);
    args.push("-O", String(level));
    const target = String(cfg.get("aot.target") || "").trim();
    if (target && !o.skipTarget)
        args.push("--target", target);
    const header = resolveExternHeader(cfg, baseDir);
    if (header)
        args.push("--extern-header", header);
    if (o.reportAlloc || cfg.get("aot.reportAlloc"))
        args.push("--report=alloc");
    return args;
}

// Parses `file:line: note[aot]: msg` remarks and the `alloc summary:` line
// emitted by `tork build --aot --report=alloc`.
function parseAotAllocReport(text, baseDir) {
    const remarks = [];
    let summary = "";
    for (const raw of String(text || "").split(/\r?\n/)) {
        const line = raw.trimEnd();
        const m = /^(.+?):(\d+): note\[aot\]: (.*)$/.exec(line);
        if (m) {
            const file = path.isAbsolute(m[1]) ? m[1] : path.resolve(baseDir || ".", m[1]);
            remarks.push({ file, line: Number(m[2]), message: m[3] });
            continue;
        }
        const s = /note\[aot\]: (alloc summary: .*)$/.exec(line);
        if (s)
            summary = s[1];
    }
    return { remarks, summary };
}

// Read-only documents made from a source file: their text is made again
// when the source is saved.
class Views {
    constructor(context) {
        this.emitter = new vscode.EventEmitter();
        this.makers = new Map(); // scheme -> async (source path) -> text
        this.openDisasm = new Set(); // virtual URIs to refresh when -O or externHeader changes
        this.explained = "";
        this.symbolicated = "";
        this.doctorText = "";
        this.targetsText = "";
        context.subscriptions.push(
            this.emitter,
            vscode.workspace.onDidSaveTextDocument((doc) => {
                if (doc.languageId === "tork" && doc.uri.scheme === "file")
                    for (const scheme of ["tork-doc", "tork-disasm", "tork-disasm-tir"])
                        this.emitter.fire(this.uri(scheme, doc.uri.fsPath));
            }),
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration("tork.disasm.optimizationLevel") ||
                    e.affectsConfiguration("tork.aot.externHeader"))
                    for (const u of this.openDisasm)
                        this.emitter.fire(vscode.Uri.parse(u));
            }),
            vscode.workspace.onDidCloseTextDocument((doc) => {
                if (doc.uri.scheme === "tork-disasm" || doc.uri.scheme === "tork-disasm-tir")
                    this.openDisasm.delete(doc.uri.toString());
            })
        );
    }

    get onDidChange() {
        return this.emitter.event;
    }

    register(context, scheme, make) {
        this.makers.set(scheme, make);
        context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme, this));
    }

    // Virtual URI carrying the exact source fsPath in query (Windows-safe) and
    // a readable filename with .md, .disasm, or .tir in path.
    uri(scheme, file) {
        const ext = scheme === "tork-doc" ? ".md" : scheme === "tork-disasm-tir" ? ".tir" : ".disasm";
        const u = vscode.Uri.from({ scheme, path: "/" + path.basename(file) + ext, query: file });
        if (scheme === "tork-disasm" || scheme === "tork-disasm-tir")
            this.openDisasm.add(u.toString());
        return u;
    }

    provideTextDocumentContent(uri) {
        if (uri.scheme === "tork-explain")
            return this.explained;
        if (uri.scheme === "tork-symbolicate")
            return this.symbolicated;
        if (uri.scheme === "tork-doctor")
            return this.doctorText;
        if (uri.scheme === "tork-targets")
            return this.targetsText;
        const make = this.makers.get(uri.scheme);
        const file = uri.query || uri.path.replace(/\.(md|disasm|tir)$/, "");
        return make ? make(file) : "";
    }
}

const explainUri = vscode.Uri.from({ scheme: "tork-explain", path: "/Tork Explain.md" });
const symbolicateUri = vscode.Uri.from({ scheme: "tork-symbolicate", path: "/Tork Symbolicated Trace.txt" });
const doctorUri = vscode.Uri.from({ scheme: "tork-doctor", path: "/Tork Doctor.txt" });
const targetsUri = vscode.Uri.from({ scheme: "tork-targets", path: "/Tork Targets.txt" });

// file:line:column of a protocol range in a file relative to the root.
function place(root, at) {
    const file = path.resolve(root || "/", at.file);
    const line = at.range.start.line + 1, col = at.range.start.character + 1;
    const link = vscode.Uri.file(file).with({ fragment: "L" + line + "," + col }).toString();
    return "[" + at.file + ":" + line + ":" + col + "](" + link + ")";
}

const code = (s) => "`" + String(s).replace(/`/g, "'") + "`";

// The explanation as Markdown (docs/toolchain/check.md#explaining-a-location).
function explanation(data, root, where) {
    const out = ["# Explain " + where, ""];
    if (data.error) {
        out.push("**" + data.error.reason + ":** " + data.error.message);
        return out.join("\n") + "\n";
    }
    if (data.inferred || data.expected)
        out.push([data.inferred && "**Type:** " + code(data.inferred), data.expected && "**Expected:** " + code(data.expected)]
            .filter(Boolean).join(" · "), "");
    const list = (title, items, show) => {
        if (items && items.length)
            out.push("## " + title, "", ...items.map((x) => "- " + show(x)), "");
    };
    const item = (x) => x.message + (x.at ? " (" + place(root, x.at) + ")" : "");
    list("Why", data.facts, item);
    list("Assumes", data.assumptions, (x) => x);
    list("Choices", data.choices, (x) => x);
    list("Fixes", data.fixes, (f) => "**" + f.data.title + "** (" + f.data.behavior + " behavior): " +
        f.data.edits.map((e) => code(e.text) + " at " + place(root, e)).join(", ") + ". " + f.data.decision + " " + f.data.cost);
    list("Writes", data.writes, (x) => x);
    list("Analysis boundary", data.limitations, item);
    if (out.length === 2)
        out.push("Nothing is known here beyond the value's type.");
    return out.join("\n") + "\n";
}

// A Markdown preview beside the source, which keeps the focus: the code
// stays where one types.
async function beside(uri, source) {
    const editor = vscode.window.visibleTextEditors.find((e) => e.document === source);
    await vscode.commands.executeCommand("markdown.showPreviewToSide", uri);
    if (editor)
        await vscode.window.showTextDocument(editor.document, editor.viewColumn);
}

async function pickMapFile() {
    const maps = await vscode.workspace.findFiles("**/*.map", "**/{node_modules,.git}/**", 50);
    if (maps.length > 0) {
        const items = maps.map((u) => ({
            label: path.basename(u.fsPath),
            description: vscode.workspace.asRelativePath(u),
            uri: u
        }));
        items.push({ label: "$(folder-opened) Browse for a .map file...", browse: true });
        const pick = await vscode.window.showQuickPick(items, { placeHolder: "Select a Tork symbol map (.map)" });
        if (!pick)
            return null;
        if (!pick.browse)
            return pick.uri.fsPath;
    }
    const chosen = await vscode.window.showOpenDialog({
        canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
        filters: { "Tork Symbol Map": ["map"], "All Files": ["*"] },
        openLabel: "Select Symbol Map"
    });
    return chosen && chosen.length > 0 ? chosen[0].fsPath : null;
}

function register(context, torkPath, client, output) {
    const views = new Views(context);
    const allocDiagnostics = vscode.languages.createDiagnosticCollection("tork-aot");
    views.register(context, "tork-doc", async (file) => {
        const r = await run(torkPath(), ["doc", file], rootOf(file));
        return r.ok ? r.stdout : "# tork doc failed\n\n```\n" + (r.stderr || String(r.error)) + "\n```\n";
    });
    views.register(context, "tork-disasm", async (file) => {
        const level = vscode.workspace.getConfiguration("tork").get("disasm.optimizationLevel", 1);
        const r = await run(torkPath(), ["disasm", "-O" + level, file], path.dirname(file));
        return r.ok ? r.stdout : r.stderr || String(r.error);
    });
    views.register(context, "tork-disasm-tir", async (file) => {
        const cfg = vscode.workspace.getConfiguration("tork");
        const level = cfg.get("disasm.optimizationLevel", 1);
        const args = ["disasm", "--tir", "-O" + level];
        const header = resolveExternHeader(cfg, rootOf(file));
        if (header)
            args.push("--extern-header", header);
        args.push(file);
        const r = await run(torkPath(), args, path.dirname(file));
        return r.ok ? r.stdout : r.stderr || String(r.error);
    });
    context.subscriptions.push(
        allocDiagnostics,
        vscode.workspace.onDidCloseTextDocument((doc) => {
            if (doc.languageId === "tork")
                allocDiagnostics.delete(doc.uri);
        }),
        vscode.workspace.registerTextDocumentContentProvider("tork-explain", views),
        vscode.workspace.registerTextDocumentContentProvider("tork-symbolicate", views),
        vscode.workspace.registerTextDocumentContentProvider("tork-doctor", views),
        vscode.workspace.registerTextDocumentContentProvider("tork-targets", views)
    );

    const torkFile = async (uri) => {
        if (!(uri instanceof vscode.Uri)) {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.languageId !== "tork") {
                vscode.window.showErrorMessage("Open a .tork file first.");
                return null;
            }
            if (editor.document.isUntitled) {
                vscode.window.showErrorMessage("Save the file first.");
                return null;
            }
            if (editor.document.isDirty)
                await editor.document.save();
            uri = editor.document.uri;
        } else {
            const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
            if (doc && doc.isDirty)
                await doc.save();
        }
        return uri;
    };

    const workspaceCwd = () => {
        const editor = vscode.window.activeTextEditor;
        const f = (editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)) ||
            (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]);
        return f ? f.uri.fsPath : process.cwd();
    };

    context.subscriptions.push(
        vscode.commands.registerCommand("tork.previewDoc", async (uri) => {
            uri = await torkFile(uri);
            if (uri)
                await beside(views.uri("tork-doc", uri.fsPath), await vscode.workspace.openTextDocument(uri));
        }),
        vscode.commands.registerCommand("tork.disasm", async (uri) => {
            uri = await torkFile(uri);
            if (uri) {
                const doc = await vscode.workspace.openTextDocument(views.uri("tork-disasm", uri.fsPath));
                await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
            }
        }),
        vscode.commands.registerCommand("tork.disasmTir", async (uri) => {
            uri = await torkFile(uri);
            if (uri) {
                const doc = await vscode.workspace.openTextDocument(views.uri("tork-disasm-tir", uri.fsPath));
                await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
            }
        }),
        vscode.commands.registerCommand("tork.auditAlloc", async (uri) => {
            uri = await torkFile(uri);
            if (!uri)
                return null;
            const cwd = rootOf(uri.fsPath);
            const cfg = vscode.workspace.getConfiguration("tork");
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tork-audit-"));
            const tmpOut = path.join(tmpDir, "audit" + (process.platform === "win32" ? ".exe" : ""));
            const args = [...aotBuildArgs(cfg, cwd, { reportAlloc: true, skipTarget: true }), uri.fsPath, "-o", tmpOut];
            let r;
            try {
                r = await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: "Auditing AOT allocations for " + path.basename(uri.fsPath) + "…"
                }, () => run(torkPath(), args, cwd, undefined, 120000));
            } finally {
                try {
                    fs.rmSync(tmpDir, { recursive: true, force: true });
                } catch (e) {
                    // best effort cleanup
                }
            }
            const combined = (r.stdout + "\n" + r.stderr).trim();
            if (output && combined) {
                output.appendLine("=== tork " + args.join(" ") + " ===");
                output.appendLine(combined);
            }
            const parsed = parseAotAllocReport(combined, cwd);
            const byFile = new Map();
            for (const item of parsed.remarks) {
                const key = item.file;
                if (!byFile.has(key))
                    byFile.set(key, []);
                const ln = Math.max(0, item.line - 1);
                const diag = new vscode.Diagnostic(
                    new vscode.Range(ln, 0, ln, 200),
                    item.message,
                    vscode.DiagnosticSeverity.Information
                );
                diag.source = "tork build --aot";
                byFile.get(key).push(diag);
            }
            allocDiagnostics.clear();
            for (const [file, list] of byFile.entries())
                allocDiagnostics.set(vscode.Uri.file(file), list);
            if (!r.ok) {
                vscode.window.showErrorMessage("tork build --aot --report=alloc failed: " +
                    (r.stderr || r.stdout || String(r.error)).trim().split(/\r?\n/)[0], "Show Output")
                    .then((pick) => { if (pick && output) output.show(true); });
                return parsed;
            }
            const msg = parsed.summary || ("AOT allocation audit complete: " + parsed.remarks.length + " note(s).");
            vscode.window.showInformationMessage(msg, "Show Output")
                .then((pick) => { if (pick && output) output.show(true); });
            return parsed;
        }),
        vscode.commands.registerCommand("tork.doctor", async () => {
            const r = await run(torkPath(), ["doctor"], workspaceCwd());
            views.doctorText = (r.stdout || r.stderr || String(r.error)).trimEnd() + "\n";
            views.emitter.fire(doctorUri);
            const doc = await vscode.workspace.openTextDocument(doctorUri);
            await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        }),
        vscode.commands.registerCommand("tork.targets", async () => {
            const r = await run(torkPath(), ["targets"], workspaceCwd());
            views.targetsText = (r.stdout || r.stderr || String(r.error)).trimEnd() + "\n";
            views.emitter.fire(targetsUri);
            const doc = await vscode.workspace.openTextDocument(targetsUri);
            await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        }),
        vscode.commands.registerCommand("tork.cacheClean", async () => {
            const cwd = workspaceCwd();
            const r = await run(torkPath(), ["cache", "clean"], cwd);
            if (!r.ok) {
                vscode.window.showErrorMessage("tork cache clean: " + (r.stderr || String(r.error)).trim());
                return;
            }
            vscode.window.showInformationMessage((r.stdout || "Cleaned Tork AOT cache.").trim());
        }),
        // From the palette: the cursor, with the code of an error under it;
        // from a diagnostic's "Explain Ennnn": its start and code.
        vscode.commands.registerCommand("tork.explain", async (uri, pos, diagnosticCode) => {
            const c = client();
            if (!c || !c.capabilities.experimental || !c.capabilities.experimental.torkExplain) {
                vscode.window.showErrorMessage("Explain needs the language server (tork.languageServer) of a tork that has tork/explain.");
                return null;
            }
            let doc;
            if (uri instanceof vscode.Uri) {
                doc = await vscode.workspace.openTextDocument(uri);
            } else {
                const editor = vscode.window.activeTextEditor;
                if (!editor || editor.document.languageId !== "tork") {
                    vscode.window.showErrorMessage("Open a .tork file first.");
                    return null;
                }
                doc = editor.document;
                pos = editor.selection.active;
                const d = vscode.languages.getDiagnostics(doc.uri).find((x) =>
                    x.range.contains(pos) && String(x.code).startsWith("E"));
                diagnosticCode = d ? String(d.code) : undefined;
            }
            await c.ready;
            const data = await c.explain(doc, pos, diagnosticCode);
            const folder = vscode.workspace.getWorkspaceFolder(doc.uri) ||
                (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]);
            const where = path.basename(doc.uri.fsPath || doc.uri.path) + ":" + (pos.line + 1) + ":" + (pos.character + 1) +
                (diagnosticCode ? " (" + diagnosticCode + ")" : "");
            views.explained = explanation(data || {}, folder ? folder.uri.fsPath : null, where);
            views.emitter.fire(explainUri);
            await beside(explainUri, doc);
            return views.explained;
        }),
        vscode.commands.registerCommand("tork.fixAll", () =>
            vscode.commands.executeCommand("editor.action.sourceAction", { kind: "source.fixAll.tork", apply: "first" })),
        vscode.commands.registerCommand("tork.symbolicate", async () => {
            const mapFile = await pickMapFile();
            if (!mapFile)
                return;
            const editor = vscode.window.activeTextEditor;
            let trace = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : "";
            if (!trace) {
                const clip = await vscode.env.clipboard.readText();
                trace = await vscode.window.showInputBox({
                    prompt: "Paste stripped crash trace (or leave clipboard text)",
                    value: clip && clip.includes("#") ? clip : "",
                    placeHolder: "=m0#1+11: attempt to perform arithmetic on nil"
                });
            }
            if (!trace)
                return;
            const r = await run(torkPath(), ["symbolicate", mapFile], path.dirname(mapFile), trace + "\n");
            if (!r.ok) {
                vscode.window.showErrorMessage("tork symbolicate: " + (r.stderr || String(r.error)).trim());
                return;
            }
            views.symbolicated = r.stdout;
            views.emitter.fire(symbolicateUri);
            const doc = await vscode.workspace.openTextDocument(symbolicateUri);
            await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        }),
        vscode.commands.registerCommand("tork.newPackage", async () => {
            const name = await vscode.window.showInputBox({
                prompt: "The new package's name",
                placeHolder: "hello",
                validateInput: (s) => (/^[A-Za-z0-9_-]{1,59}$/.test(s) ? null :
                    "Letters, digits, _ and -, at most 59 of them.")
            });
            if (!name)
                return;
            const folders = await vscode.window.showOpenDialog({
                canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: "Create Here",
                defaultUri: vscode.workspace.workspaceFolders ? vscode.workspace.workspaceFolders[0].uri : undefined
            });
            if (!folders || folders.length === 0)
                return;
            const parent = folders[0].fsPath;
            const r = await run(torkPath(), ["new", name], parent);
            if (!r.ok) {
                vscode.window.showErrorMessage("tork new: " + (r.stderr || String(r.error)).trim());
                return;
            }
            const open = await vscode.window.showInformationMessage("Created the package " + name + ".", "Open Folder");
            if (open)
                await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(path.join(parent, name)));
        })
    );
    return views;
}

module.exports = { register, explanation, aotBuildArgs, parseAotAllocReport };
