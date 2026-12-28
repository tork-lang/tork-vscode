// Real VS Code integration session for tork-vscode, run by test/vscode.sh.
// Exercises: language client (tork lsp), TextMate grammar, Test Explorer
// (tork test --json), inline evaluation (tork repl --json), and debugger
// (tork debug --dap) against self-contained fixtures in test/fixtures/.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const fixtures = path.resolve(__dirname, "fixtures");
const program = path.join(fixtures, "debug", "program.tork");

function waitFor(events, test, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timed out waiting: " + JSON.stringify(events).slice(0, 3000))), ms);
        const check = () => {
            const e = events.find(test);
            if (e) {
                clearTimeout(timer);
                resolve(e);
            } else {
                setTimeout(check, 50);
            }
        };
        check();
    });
}

async function until(test, ms) {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100)))
        if (await test())
            return;
    throw new Error("timed out waiting");
}

function getExtension() {
    const ext = vscode.extensions.getExtension("tork.tork") ||
        vscode.extensions.all.find((e) => e.extensionPath === path.resolve(__dirname, ".."));
    if (!ext)
        throw new Error("tork.tork extension not found");
    return ext;
}

async function language() {
    const fail = (what) => { throw new Error(what); };
    const main = path.join(fixtures, "lsp", "main.tork");
    const doc = await vscode.workspace.openTextDocument(main);
    await vscode.window.showTextDocument(doc);
    const edit = new vscode.WorkspaceEdit();
    const line = doc.lineCount - 1;
    edit.insert(doc.uri, new vscode.Position(line, 0), "let  bad: Double = \"x\"\n" +
        "func nameLength(_ names: [String: String], _ id: String) -> Double {\n    let name = names[id]\n    return #name\n}\n" +
        "class Link {\n    var socket: Int? = nil\n}\nfunc cut(_ b: Link) -> Int {\n    b.socket = nil\n    return b.socket\n}\n");
    await vscode.workspace.applyEdit(edit);
    await until(() => vscode.languages.getDiagnostics(doc.uri).some((d) =>
        d.range.start.line === line && d.severity === vscode.DiagnosticSeverity.Error), 20000);
    const at = (needle, delta) => doc.positionAt(doc.getText().indexOf(needle) + delta);
    const hovers = await vscode.commands.executeCommand("vscode.executeHoverProvider", doc.uri, at("Point(x: 3", 2));
    const shown = hovers.flatMap((h) => h.contents.map((c) => c.value || String(c))).join("\n");
    if (!shown.includes("A point in the plane."))
        fail("hover: " + shown);
    const defs = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", doc.uri, at("greet(\"ann\")", 1));
    if (!defs.some((d) => (d.uri || d.targetUri).fsPath.endsWith(path.join("lib", "util.tork"))))
        fail("definition: " + JSON.stringify(defs));
    const list = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", doc.uri, at("p.length", 2));
    const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
    if (!["x", "y", "length"].every((l) => labels.includes(l)))
        fail("completion: " + labels.join(" "));
    const attrDoc = await vscode.workspace.openTextDocument({ language: "tork", content: "effect AssetLoad\n@p\n@forbid(A\n" });
    await until(async () => ((await vscode.commands.executeCommand("vscode.executeCompletionItemProvider",
        attrDoc.uri, new vscode.Position(1, 2)))?.items || []).some((i) => (typeof i.label === "string" ? i.label : i.label.label) === "pure"), 10000);
    const efItems = (await vscode.commands.executeCommand("vscode.executeCompletionItemProvider",
        attrDoc.uri, new vscode.Position(2, 9)))?.items || [];
    if (!efItems.some((i) => (typeof i.label === "string" ? i.label : i.label.label) === "AssetLoad"))
        fail("effect completion: " + JSON.stringify(efItems));
    const sig = await vscode.commands.executeCommand("vscode.executeSignatureHelpProvider", doc.uri, at("twice(p", 6));
    if (!sig || sig.signatures[0].parameters.length !== 1 || !sig.signatures[0].label.endsWith("-> Double"))
        fail("signature help: " + JSON.stringify(sig));
    const refs = await vscode.commands.executeCommand("vscode.executeReferenceProvider", doc.uri, at("func twice", 6));
    if (refs.length !== 2)
        fail("references: " + JSON.stringify(refs));
    const symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
    const point = symbols.find((s) => s.name === "Point");
    if (!point || point.children.map((c) => c.name).join(" ") !== "x y length")
        fail("outline: " + JSON.stringify(symbols));
    const folds = await vscode.commands.executeCommand("vscode.executeFoldingRangeProvider", doc.uri);
    if (!folds.some((f) => f.start === point.range.start.line))
        fail("folding: " + JSON.stringify(folds));
    await until(() => vscode.languages.getDiagnostics(doc.uri).some((d) => d.code === "W1006"), 20000);
    const unused = vscode.languages.getDiagnostics(doc.uri).find((d) => d.code === "W1006");
    const fixes = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", doc.uri, unused.range);
    if (!fixes.some((f) => /^Prefix '.+' with _$/.test(f.title)) || !(unused.tags || []).includes(vscode.DiagnosticTag.Unnecessary))
        fail("quick fix: " + JSON.stringify(fixes.map((f) => f.title)));
    const errors = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.code === "E1001");
    const maybe = errors.find((d) => d.message.includes("before '#'"));
    const changed = errors.find((d) => d.message.includes("may be nil here"));
    const nilFixes = maybe ? await vscode.commands.executeCommand("vscode.executeCodeActionProvider", doc.uri, maybe.range) : [];
    if (!maybe || !nilFixes.some((f) => f.title === "Use \"\" when name is nil") || !nilFixes.some((f) => f.title === "Explain E1001"))
        fail("E1001: " + JSON.stringify({ errors, titles: nilFixes.map((f) => f.title) }));
    if (!changed || !(changed.relatedInformation || []).some((r) => r.message === "changed here" &&
        r.location.range.start.line === at("b.socket = nil", 0).line))
        fail("evidence: " + JSON.stringify(changed));
    const explained = await vscode.commands.executeCommand("tork.explain", doc.uri, maybe.range.start, "E1001");
    if (!explained || !explained.includes("**Type:** `String?`") || !explained.includes("## Why") ||
        vscode.window.activeTextEditor.document !== doc)
        fail("explain: " + explained);
    const hints = await vscode.commands.executeCommand("vscode.executeInlayHintProvider", doc.uri,
        new vscode.Range(0, 0, doc.lineCount, 0));
    if (!hints.some((h) => h.label === ": Point" && h.position.line === at("let p", 5).line))
        fail("inlay hints: " + JSON.stringify(hints));
    const legend = await vscode.commands.executeCommand("vscode.provideDocumentSemanticTokensLegend", doc.uri);
    const tokens = await vscode.commands.executeCommand("vscode.provideDocumentSemanticTokens", doc.uri);
    const decoded = [];
    for (let i = 0, l = 0, c = 0; tokens && i < tokens.data.length; i += 5) {
        l += tokens.data[i];
        c = tokens.data[i] ? tokens.data[i + 1] : c + tokens.data[i + 1];
        decoded.push(l + ":" + c + ":" + legend.tokenTypes[tokens.data[i + 3]]);
    }
    const pointName = at("class Point", 6);
    if (!decoded.includes(pointName.line + ":" + pointName.character + ":class"))
        fail("semantic tokens: " + decoded.join(" "));
    const structDoc = await vscode.workspace.openTextDocument({
        language: "tork",
        content: "struct Vec2 {\n    var x: Double = 0.0\n    var y: Double = 0.0\n}\nlet v = Vec2(x: 1.0, y: 2.0)\n"
    });
    const structHovers = await vscode.commands.executeCommand("vscode.executeHoverProvider",
        structDoc.uri, new vscode.Position(0, 8));
    const structHoverText = (structHovers || []).flatMap((h) => h.contents.map((c) => c.value || String(c))).join("\n");
    if (!structHoverText.includes("struct"))
        fail("struct hover: " + structHoverText);
    const all = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", doc.uri,
        new vscode.Range(0, 0, 0, 0), "source.fixAll");
    if (all.length !== 1 || all[0].kind.value !== "source.fixAll.tork" || !all[0].edit.get(doc.uri)[0].newText.includes("let _bad"))
        fail("Fix All: " + JSON.stringify(all));
    const renamed = await vscode.commands.executeCommand("vscode.executeDocumentRenameProvider", doc.uri, at("twice(p", 1), "double");
    const edits = renamed.get(doc.uri);
    if (edits.length !== 2 || !edits.every((e) => e.newText === "double"))
        fail("rename: " + JSON.stringify(edits));
    const formatted = await vscode.commands.executeCommand("vscode.executeFormatDocumentProvider", doc.uri,
        { tabSize: 4, insertSpaces: true });
    const tidy = new vscode.WorkspaceEdit();
    tidy.set(doc.uri, formatted || []);
    await vscode.workspace.applyEdit(tidy);
    if (doc.lineAt(line).text !== "let bad: Double = \"x\"")
        fail("formatting: " + JSON.stringify(formatted));
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await grammar();
    console.log("vscode language ok: diagnostics, hover, definition, completion, signature help, references, " +
        "outline, folding, quick fixes, explain, inlay hints, semantic tokens, fix all, rename, formatting, grammar");
}

// Checks TextMate grammar scopes on docs/language/ (if TORK_DOCS or ../tork/docs/language exists),
// otherwise on all .tork files under test/fixtures/.
async function grammar() {
    const out = path.resolve(__dirname, "..", "build", "test-vscode", "samples");
    fs.mkdirSync(out, { recursive: true });
    const docsDir = process.env.TORK_DOCS || path.resolve(__dirname, "..", "..", "tork", "docs", "language");
    const sampleFiles = [];
    if (fs.existsSync(docsDir)) {
        const text = fs.readdirSync(docsDir).filter((f) => f.endsWith(".md")).sort()
            .map((f) => fs.readFileSync(path.join(docsDir, f), "utf8")).join("");
        const blocks = [...text.matchAll(/^```swift\n([\s\S]*?)^```/gm)].map((m) => m[1]);
        for (let i = 0; i < blocks.length; i++) {
            const file = path.join(out, "sample" + String(i + 1).padStart(2, "0") + ".tork");
            fs.writeFileSync(file, blocks[i]);
            sampleFiles.push(file);
        }
    } else {
        const collect = (dir) => {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                if (ent.isDirectory()) collect(full);
                else if (ent.name.endsWith(".tork")) sampleFiles.push(full);
            }
        };
        collect(fixtures);
    }
    const bad = [];
    let scoped = 0;
    for (const file of sampleFiles) {
        const tokens = await vscode.commands.executeCommand("_workbench.captureSyntaxTokens", vscode.Uri.file(file));
        for (const t of tokens || []) {
            scoped += /\bsource\.tork\b/.test(t.t);
            if (/\binvalid\./.test(t.t))
                bad.push(path.basename(file) + ": " + JSON.stringify(t.c) + " " + t.t);
        }
    }
    if (sampleFiles.length === 0 || scoped === 0 || bad.length)
        throw new Error("grammar: " + sampleFiles.length + " samples, " + scoped + " tokens; " + bad.slice(0, 20).join("; "));
}

async function testing() {
    const fail = (what) => { throw new Error(what); };
    const ext = getExtension();
    const tests = ext.exports.tests;
    const file = path.join(fixtures, "package", "Tests", "ShapesTests", "shapes_test.tork");
    await tests.discoverAll();
    const item = tests.ctrl.items.get(file);
    let test = null;
    if (item)
        item.children.forEach((c) => { test = c; });
    if (!test || test.label !== "merged library" || test.range.start.line !== 2)
        fail("test discovery: " + JSON.stringify(item && test && { label: test.label, range: test.range }));
    const results = [];
    const run = tests.ctrl.createTestRun;
    tests.ctrl.createTestRun = (req) => {
        const r = run.call(tests.ctrl, req);
        const passed = r.passed.bind(r);
        r.passed = (t, ms) => { results.push(t.label); passed(t, ms); };
        return r;
    };
    await tests.run(new vscode.TestRunRequest([test]), new vscode.CancellationTokenSource().token, true);
    tests.ctrl.createTestRun = run;
    if (results.join() !== "merged library")
        fail("test run (with contracts): " + JSON.stringify(results));
    const hang = path.resolve(__dirname, "hang.tork");
    const started = Date.now();
    await tests.listFile(hang);
    if (Date.now() - started > 20000 || tests.running.size !== 0 || tests.ctrl.items.get(hang))
        fail("a listing that never ends: " + (Date.now() - started) + " ms, " + tests.running.size + " running");
    console.log("vscode testing ok: discovery, run, a listing cut off");
}

// AOT: the TIR view, the allocation audit, and builds whose errors become problems.
async function aot() {
    const fail = (what) => { throw new Error(what); };
    const uri = (name) => vscode.Uri.file(path.join(fixtures, "aot", name));
    await vscode.commands.executeCommand("tork.disasmTir", uri("alloc.tork"));
    const tir = vscode.window.activeTextEditor.document;
    if (tir.uri.scheme !== "tork-disasm-tir" || !tir.getText().includes("struct #0 Point"))
        fail("TIR view: " + tir.uri + " " + tir.getText().slice(0, 300));
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    const report = await vscode.commands.executeCommand("tork.auditAlloc", uri("alloc.tork"));
    const notes = vscode.languages.getDiagnostics(uri("alloc.tork")).filter((d) => d.source === "tork build --aot");
    if (!report || !/1 loop heap allocation.*1 boxed struct/.test(report.summary) ||
        notes.map((d) => d.range.start.line).join() !== "11,17")
        fail("allocation audit: " + JSON.stringify({ report, notes }));
    for (const [name, source, line] of [["forbidden.tork", "tork build --aot", 2], ["syntax.tork", "tork", 0]]) {
        await vscode.commands.executeCommand("tork.buildAot", uri(name));
        await until(() => vscode.languages.getDiagnostics(uri(name)).some((d) =>
            d.source === source && d.range.start.line === line && d.severity === vscode.DiagnosticSeverity.Error), 20000)
            .catch(() => fail("build problems of " + name + ": " + JSON.stringify(vscode.languages.getDiagnostics(uri(name)))));
    }
    fs.rmSync(path.join(fixtures, "aot", "build"), { recursive: true, force: true });
    fs.rmSync(path.join(fixtures, "aot", ".build"), { recursive: true, force: true });
    console.log("vscode aot ok: TIR view, allocation audit, build problems");
}

async function evaluation() {
    const fail = (what) => { throw new Error(what); };
    const ext = getExtension();
    const repl = ext.exports.repl;
    const doc = await vscode.workspace.openTextDocument({
        language: "tork",
        content: "import Inspect\nlet a = 2\nfunc twice(_ n: Double) -> Double {\n    n * 2\n}\ntwice(a) + 1\nnil + a\n" +
            "Inspect.describe(a)\n"
    });
    const editor = await vscode.window.showTextDocument(doc);
    const at = async (line, endLine) => {
        editor.selection = new vscode.Selection(line, 1, endLine === undefined ? line : endLine,
            endLine === undefined ? 1 : doc.lineAt(endLine).text.length);
        await vscode.commands.executeCommand("tork.evaluate");
    };
    const shown = () => (repl.results.get(doc.uri.toString()) || []).map((r) => r.line + ":" + r.text).sort().join(" | ");
    await until(async () => ((await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri)) || [])
        .length > 0, 20000);
    await at(1);
    await at(5);
    await at(6, 6);
    await at(7);
    const want = "1:⇒ ✓ | 5:⇒ 5 | 6:⚠ attempt to perform arithmetic (add) on nil and number | 7:⇒ \"2\"";
    if (shown() !== want)
        fail("inline results: " + shown());
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(3, 4, 3, 9), "n * 3");
    await vscode.workspace.applyEdit(edit);
    if (shown() !== "")
        fail("an edit clears the results: " + shown());
    await at(5);
    if (shown() !== "5:⇒ 7")
        fail("a changed declaration: " + shown());
    await vscode.commands.executeCommand("tork.restartRepl");
    if (shown() !== "")
        fail("a restart clears the results: " + shown());
    await at(5);
    if (!shown().startsWith("5:⚠ attempt to perform arithmetic"))
        fail("a new session: " + shown());
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    console.log("vscode evaluation ok: declaration, line, declarations and imports sent first, error, edit, restart");
}

async function run() {
    const events = [];
    vscode.debug.registerDebugAdapterTrackerFactory("tork", {
        createDebugAdapterTracker() {
            return { onDidSendMessage: (m) => events.push(m) };
        }
    });
    await vscode.workspace.getConfiguration("tork").update("path", process.env.TORK, vscode.ConfigurationTarget.Global);
    await language();
    await testing();
    await aot();
    await evaluation();
    vscode.debug.addBreakpoints([
        new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(program), new vscode.Position(4, 0)), true, "b == 2")
    ]);
    const started = await vscode.debug.startDebugging(undefined, {
        type: "tork", request: "launch", name: "session", program, cwd: path.dirname(program)
    });
    if (!started)
        throw new Error("the session did not start");
    const stopped = (n) => (m) => m.type === "event" && m.event === "stopped" &&
        events.filter((x) => x.type === "event" && x.event === "stopped").indexOf(m) === n;
    await waitFor(events, stopped(0), 20000);
    const s = vscode.debug.activeDebugSession;
    const fail = (what) => { throw new Error(what); };
    const stack = await s.customRequest("stackTrace", { threadId: 1 });
    if (stack.stackFrames[0].name !== "add" || stack.stackFrames[0].line !== 5)
        fail("breakpoint stop: " + JSON.stringify(stack.stackFrames[0]));
    const scopes = await s.customRequest("scopes", { frameId: 0 });
    const locals = await s.customRequest("variables", { variablesReference: scopes.scopes[0].variablesReference });
    if (locals.variables.map((v) => v.name + "=" + v.value).join(" ") !== "a=1 b=2")
        fail("conditional breakpoint, locals: " + JSON.stringify(locals.variables));
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await s.customRequest("next", { threadId: 1 });
    await waitFor(events, stopped(1), 20000);
    const after = await s.customRequest("stackTrace", { threadId: 1 });
    if (after.stackFrames[0].line !== 6)
        fail("next: " + JSON.stringify(after.stackFrames[0]));
    vscode.debug.addBreakpoints([
        new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(program), new vscode.Position(19, 0)))
    ]);
    await new Promise((r) => setTimeout(r, 500));
    await s.customRequest("continue", { threadId: 1 });
    await waitFor(events, stopped(2), 20000);
    await s.customRequest("stepIn", { threadId: 1 });
    await waitFor(events, stopped(3), 20000);
    const inner = await s.customRequest("scopes", { frameId: 0 });
    const ups = await s.customRequest("variables", { variablesReference: inner.scopes[1].variablesReference });
    if (ups.variables.map((v) => v.name + "=" + v.value).sort().join(" ") !== "scale=10 total=6")
        fail("upvalues: " + JSON.stringify(ups.variables));
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await s.customRequest("continue", { threadId: 1 });
    await waitFor(events, stopped(4), 20000);
    await s.customRequest("continue", { threadId: 1 });
    await waitFor(events, (m) => m.type === "event" && m.event === "exited", 20000);
    console.log("vscode session ok: conditional breakpoint, locals, next, step in, upvalues, exception, exit");
}

module.exports = { run };
