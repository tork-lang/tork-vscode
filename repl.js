// Inline evaluation: code from the editor runs in a `tork repl --json` session
// (docs/toolchain/repl.md#for-editors), one per folder of the files evaluated,
// so relative imports resolve as for `tork run`; each result shows after
// the code it came from. Declarations stay in the session, as in the REPL,
// and before each evaluation the file's imports and its type and function
// declarations that are new or changed are sent first (defining them runs
// nothing else; an imported file runs once, when first imported). When a
// session ends, its results go, and the next evaluation says it starts anew.
const vscode = require("vscode");
const cp = require("child_process");
const path = require("path");

const MAXSHOWN = 120;

// The outline's kinds (VS Code's SymbolKind) whose declaration only defines
// something: import, func and type func, class and extension, enum,
// protocol, typealias. Not `func a.b.c` (a method, which assigns into a
// table), let, var or statements.
const DEFINES = new Set([
    vscode.SymbolKind.Module, vscode.SymbolKind.Function, vscode.SymbolKind.Class, vscode.SymbolKind.Enum,
    vscode.SymbolKind.Interface, vscode.SymbolKind.TypeParameter
]);

class Session {
    // onEnd(why) runs once when the process ends on its own.
    constructor(tork, cwd, output, onEnd) {
        this.output = output;
        this.nextId = 1;
        this.pending = new Map();
        this.sent = new Map(); // "uri#name": the declaration's text the session has
        this.rest = "";
        this.proc = cp.spawn(tork, ["repl", "--json"], { cwd });
        if (this.proc.stdin)
            this.proc.stdin.on("error", () => {});
        this.proc.stdout.setEncoding("utf8");
        this.proc.stdout.on("data", (chunk) => this.receive(chunk));
        this.proc.stderr.on("data", (chunk) => output.append(chunk.toString()));
        const gone = (why) => {
            if (!this.proc)
                return;
            this.proc = null;
            for (const p of this.pending.values())
                p.reject(new Error("tork repl " + why));
            this.pending.clear();
            onEnd(why);
        };
        this.proc.on("error", (e) => gone(e.message));
        this.proc.on("exit", (code) => gone("exited with " + code));
    }

    receive(text) {
        this.rest += text;
        let nl;
        while ((nl = this.rest.indexOf("\n")) >= 0) {
            const line = this.rest.slice(0, nl);
            this.rest = this.rest.slice(nl + 1);
            let answer;
            try {
                answer = JSON.parse(line);
            } catch (e) {
                continue;
            }
            const p = this.pending.get(answer.id);
            if (p) {
                this.pending.delete(answer.id);
                p.resolve(answer);
            }
        }
    }

    evaluate(code) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            if (!this.proc)
                return reject(new Error("tork repl is not running"));
            this.pending.set(id, { resolve, reject });
            this.proc.stdin.write(JSON.stringify({ id, code }) + "\n");
        });
    }

    // Ends the session, even while code runs, and fails what waits on it.
    stop() {
        const proc = this.proc;
        this.proc = null;
        for (const p of this.pending.values())
            p.reject(new Error("the REPL session was restarted"));
        this.pending.clear();
        if (proc)
            proc.kill("SIGKILL");
    }
}

// One line of a value, cut to fit after the code.
function oneLine(s) {
    s = s.replace(/\s*\n\s*/g, " ");
    return s.length > MAXSHOWN ? s.slice(0, MAXSHOWN - 1) + "…" : s;
}

class Repl {
    constructor(context, torkPath) {
        this.torkPath = torkPath;
        this.output = vscode.window.createOutputChannel("Tork REPL");
        this.sessions = new Map();
        this.results = new Map(); // document uri: [{ line, text, hover, error }]
        this.folders = new Map(); // document uri: the folder of the session it ran in
        this.ended = new Set();   // folders whose session ended, until one starts again
        this.resultType = vscode.window.createTextEditorDecorationType({
            after: { color: new vscode.ThemeColor("editorInlayHint.foreground"), margin: "0 0 0 1.5em" },
            rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
        });
        this.errorType = vscode.window.createTextEditorDecorationType({
            after: { color: new vscode.ThemeColor("errorForeground"), margin: "0 0 0 1.5em" },
            rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
        });
        this.flashType = vscode.window.createTextEditorDecorationType({
            backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground")
        });
        // An evaluation still running after a moment: a click restarts the
        // session, which ends it (code that never ends would keep a core busy).
        this.busy = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.busy.text = "$(sync~spin) Tork: evaluating…";
        this.busy.tooltip = "Click to stop it (restarts the REPL session)";
        this.busy.command = "tork.restartRepl";
        this.pendingCount = 0;
        context.subscriptions.push(
            this.output, this.resultType, this.errorType, this.flashType, this.busy,
            { dispose: () => this.sessions.forEach((s) => s.stop()) },
            vscode.commands.registerCommand("tork.evaluate", () => this.evaluateAtCursor()),
            vscode.commands.registerCommand("tork.evaluateFile", () => this.evaluateFile()),
            vscode.commands.registerCommand("tork.clearResults", () => this.clear()),
            vscode.commands.registerCommand("tork.restartRepl", () => this.restart()),
            vscode.commands.registerCommand("tork.showRepl", () => this.output.show(true)),
            // An edit makes a document's results stale.
            vscode.workspace.onDidChangeTextDocument((e) => {
                if (e.contentChanges.length > 0 && this.results.has(e.document.uri.toString()))
                    this.clear(e.document);
            }),
            vscode.window.onDidChangeVisibleTextEditors(() => this.redraw())
        );
    }

    session(doc) {
        const cwd = doc.uri.scheme === "file" ? path.dirname(doc.uri.fsPath)
            : ((vscode.workspace.workspaceFolders || [])[0] || { uri: { fsPath: process.cwd() } }).uri.fsPath;
        let s = this.sessions.get(cwd);
        if (!s || !s.proc) {
            s = new Session(this.torkPath(), cwd, this.output, (why) => this.end(cwd, "the session " + why));
            this.sessions.set(cwd, s);
            this.output.appendLine("// a new session in " + cwd);
            if (this.ended.delete(cwd))
                vscode.window.setStatusBarMessage("$(info) Tork: a new REPL session; what earlier evaluations defined is gone",
                    8000);
        }
        this.folders.set(doc.uri.toString(), cwd);
        return s;
    }

    // A folder's session is over: its results no longer say what the
    // session holds.
    end(cwd, why) {
        this.output.appendLine("// " + why + " (" + cwd + ")");
        this.ended.add(cwd);
        for (const [uri, folder] of this.folders)
            if (folder === cwd)
                this.results.delete(uri);
        this.redraw();
    }

    restart() {
        this.busy.hide();
        const cwds = [...this.sessions.keys()];
        this.sessions.forEach((s) => s.stop());
        this.sessions.clear();
        cwds.forEach((cwd) => this.end(cwd, "the session was restarted"));
    }

    // The file's top-level declarations that only define something, with
    // their whole lines.
    async declarations(doc) {
        let symbols = [];
        try {
            symbols = (await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri)) || [];
        } catch (e) {
            return [];
        }
        return symbols.filter((s) => s.range && DEFINES.has(s.kind)).map((s) => {
            const range = new vscode.Range(new vscode.Position(s.range.start.line, 0), doc.lineAt(s.range.end.line).range.end);
            return { key: doc.uri.toString() + "#" + s.name, range, text: doc.getText(range) };
        });
    }

    // Sends the declarations the session lacks or has an older text of,
    // except those the code being evaluated overlaps.
    async define(session, doc, range) {
        for (const d of await this.declarations(doc)) {
            if (range && d.range.intersection(range))
                continue;
            if (session.sent.get(d.key) === d.text)
                continue;
            let a;
            try {
                a = await session.evaluate(d.text);
            } catch (e) {
                return;
            }
            session.sent.set(d.key, d.text);
            this.output.appendLine("// defined " + d.key.slice(d.key.lastIndexOf("#") + 1) +
                (a.error !== undefined ? ": " + a.error : ""));
        }
    }

    // The code to run: the selection, else the top-level declaration at the
    // cursor (from the language server's outline), else the line.
    async target(editor) {
        const doc = editor.document;
        const sel = editor.selection;
        if (!sel.isEmpty)
            return new vscode.Range(sel.start, sel.end);
        const pos = sel.active;
        try {
            const symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
            const top = (symbols || []).find((s) => s.range && s.range.contains(pos));
            if (top)
                return new vscode.Range(new vscode.Position(top.range.start.line, 0), top.range.end);
        } catch (e) {
            // no outline: the line
        }
        const line = doc.lineAt(pos.line);
        return line.isEmptyOrWhitespace ? null : line.range;
    }

    async evaluateAtCursor() {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "tork")
            return;
        const range = await this.target(editor);
        if (!range)
            return;
        await this.run(editor, range, editor.document.getText(range));
    }

    async evaluateFile() {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "tork")
            return;
        const doc = editor.document;
        const last = doc.lineAt(doc.lineCount - 1).range;
        if (doc.uri.scheme !== "file") {
            await this.run(editor, new vscode.Range(0, 0, last.end.line, last.end.character), doc.getText(), true);
            return;
        }
        if (doc.isDirty)
            await doc.save();
        await this.run(editor, new vscode.Range(last.end, last.end), ":load " + doc.uri.fsPath, true);
    }

    async run(editor, range, code, whole) {
        const doc = editor.document;
        editor.setDecorations(this.flashType, [range]);
        setTimeout(() => {
            if (!editor.document.isClosed)
                editor.setDecorations(this.flashType, []);
        }, 250);
        this.output.appendLine("> " + (whole ? code : code.replace(/\n/g, "\n  ")));
        let a;
        const session = this.session(doc);
        this.pendingCount++;
        const slow = setTimeout(() => this.busy.show(), 2000);
        try {
            if (!whole)
                await this.define(session, doc, range);
            a = await session.evaluate(code);
            // What the session now has: the declarations this code was, or
            // all of them after the file.
            for (const d of await this.declarations(doc))
                if (whole || range.contains(d.range) || d.text.trim() === code.trim())
                    session.sent.set(d.key, d.text);
        } catch (e) {
            a = { error: e.message, output: "" };
        } finally {
            clearTimeout(slow);
            if (--this.pendingCount === 0)
                this.busy.hide();
        }
        if (a.output)
            this.output.append(a.output);
        let result;
        if (a.error !== undefined) {
            this.output.appendLine("error: " + a.error);
            // "stdin:2:5: message" is line 2 of the code (or of the file, for :load).
            const m = /^(?:stdin|.*\.tork):(\d+):(?:\d+:)? ?(.*)$/s.exec(a.error);
            let line = m ? (whole ? 0 : range.start.line) + Number(m[1]) - 1 : range.end.line;
            // An error in code sent earlier (a declaration sent first) has a
            // line of that code: show it on the code that ran.
            if (!whole && (line < range.start.line || line > range.end.line))
                line = range.end.line;
            result = { line: Math.min(Math.max(line, 0), doc.lineCount - 1), text: "⚠ " + oneLine(m ? m[2] : a.error),
                hover: a.error, error: true };
        } else {
            const shown = a.value !== undefined && a.value !== "" ? a.value
                : a.output ? a.output.trimEnd().split("\n").pop() : "✓";
            this.output.appendLine(a.value !== undefined ? "⇒ " + a.value : "✓");
            result = { line: range.end.line - (range.end.character === 0 && range.end.line > range.start.line ? 1 : 0),
                text: "⇒ " + oneLine(shown), hover: (a.output || "") + (a.value !== undefined ? a.value : ""),
                error: false };
        }
        const key = doc.uri.toString();
        const list = (this.results.get(key) || []).filter((r) => r.line !== result.line);
        list.push(result);
        this.results.set(key, list);
        this.redraw();
    }

    clear(doc) {
        if (doc)
            this.results.delete(doc.uri.toString());
        else
            this.results.clear();
        this.redraw();
    }

    redraw() {
        for (const editor of vscode.window.visibleTextEditors) {
            const list = this.results.get(editor.document.uri.toString()) || [];
            const deco = (r) => {
                const end = editor.document.lineAt(Math.min(r.line, editor.document.lineCount - 1)).range.end;
                const hover = new vscode.MarkdownString();
                hover.appendCodeblock(r.hover || r.text, r.error ? "text" : "tork");
                return { range: new vscode.Range(end, end), hoverMessage: hover, renderOptions: { after: { contentText: r.text } } };
            };
            editor.setDecorations(this.resultType, list.filter((r) => !r.error).map(deco));
            editor.setDecorations(this.errorType, list.filter((r) => r.error).map(deco));
        }
        vscode.commands.executeCommand("setContext", "tork.hasResults", this.results.size > 0);
    }
}

module.exports = { Repl };
