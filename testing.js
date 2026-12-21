// The Test Explorer: tests come from `tork test --json --list` and results
// from `tork test --json` (docs/toolchain/test.md); debugging runs a test file
// under `tork debug --dap` with `test` set (docs/toolchain/debug.md). Test
// files are those with a Tests or tests folder in their path, as for
// Testing's environment (docs/toolchain/lint.md), that declare tests: listing
// runs a file's top-level code, so a script that only lives under tests/
// (and may never end) is not run. Each file is listed by a process of its
// own, killed when it takes too long, when the file is listed again, or
// when the extension stops.
const vscode = require("vscode");
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const PATTERN = "**/{Tests,tests}/**/*.tork";
const EXCLUDE = "**/{build,.build,node_modules}/**";
const EXCLUDED_DIR = /(?:^|\/)(?:build|\.build|node_modules)\//;
const LISTLIMIT = 10000; // ms a file's listing may take
const DECLARES = /\b(?:test|suite|benchmark)\s*\(/;

function isExcluded(file) {
    return EXCLUDED_DIR.test(file.replace(/\\/g, "/"));
}

// Whether a file declares tests through Testing's names; the tork command
// decides which, this only avoids running scripts that declare none.
function declaresTests(file) {
    try {
        const st = fs.statSync(file);
        return st.size < (1 << 20) && DECLARES.test(fs.readFileSync(file, "utf8"));
    } catch (e) {
        return false;
    }
}

// The folder a test file runs from: its package's (the nearest
// Package.tork above it, in the workspace), else its workspace folder's.
function rootOf(file) {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file));
    const top = folder ? folder.uri.fsPath : path.dirname(file);
    const prefix = top.endsWith(path.sep) ? top : top + path.sep;
    for (let dir = path.dirname(file); dir === top || dir.startsWith(prefix); dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, "Package.tork")))
            return dir;
        if (dir === path.dirname(dir))
            break;
    }
    return top;
}

// Every tork process the Test Explorer runs, to kill when it stops.
const running = new Set();

// Runs tork with args in cwd; calls each with every JSON event line. The
// process is killed on token's cancellation or after limit ms.
function events(tork, args, cwd, each, token, limit) {
    return new Promise((resolve) => {
        const proc = cp.spawn(tork, args, { cwd });
        let timer = null;
        running.add(proc);
        if (limit)
            timer = setTimeout(() => { proc.timedOut = true; proc.kill("SIGKILL"); }, limit);
        let rest = "";
        let stderr = "";
        proc.stdout.on("data", (chunk) => {
            rest += chunk.toString();
            let nl;
            while ((nl = rest.indexOf("\n")) >= 0) {
                const line = rest.slice(0, nl);
                rest = rest.slice(nl + 1);
                try {
                    each(JSON.parse(line));
                } catch (e) {
                    // not an event
                }
            }
        });
        proc.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        const done = (r) => {
            clearTimeout(timer);
            running.delete(proc);
            resolve(r);
        };
        proc.on("error", (e) => done({ code: -1, stderr: e.message }));
        proc.on("close", (code) => done({ code, stderr, timedOut: !!proc.timedOut }));
        if (token)
            token.onCancellationRequested(() => proc.kill("SIGKILL"));
    });
}

class Tests {
    constructor(context, torkPath, output) {
        this.torkPath = torkPath;
        this.output = output;
        this.meta = new WeakMap(); // item: { file, name (its full name, or null for a file), test }
        this.listing = new Map();  // file: the cancellation of its listing in progress
        this.changed = new Set();  // files saved since the last listing
        this.debounce = null;
        this.ctrl = vscode.tests.createTestController("tork", "Tork");
        this.ctrl.resolveHandler = () => this.discoverAll();
        this.ctrl.refreshHandler = () => this.discoverAll();
        this.ctrl.createRunProfile("Run", vscode.TestRunProfileKind.Run, (req, token) => this.run(req, token, false), true);
        this.ctrl.createRunProfile("Run (Check Contracts)", vscode.TestRunProfileKind.Run, (req, token) => this.run(req, token, true), false);
        this.ctrl.createRunProfile("Debug", vscode.TestRunProfileKind.Debug, (req, token) => this.debug(req, token), true);
        const watcher = vscode.workspace.createFileSystemWatcher(PATTERN);
        context.subscriptions.push(
            this.ctrl,
            watcher,
            watcher.onDidCreate((uri) => { if (!isExcluded(uri.fsPath)) this.later(uri.fsPath); }),
            watcher.onDidChange((uri) => { if (!isExcluded(uri.fsPath)) this.later(uri.fsPath); }),
            watcher.onDidDelete((uri) => { if (!isExcluded(uri.fsPath)) this.ctrl.items.delete(uri.fsPath); }),
            { dispose: () => { clearTimeout(this.debounce); running.forEach((p) => p.kill("SIGKILL")); } }
        );
        this.running = running;
    }

    async discoverAll() {
        const uris = await vscode.workspace.findFiles(PATTERN, EXCLUDE);
        const files = uris.map((u) => u.fsPath);
        const present = new Set(files);
        for (const [id] of this.ctrl.items)
            if (!present.has(id))
                this.ctrl.items.delete(id);
        await this.discover(files);
    }

    // A file saved: listed again shortly, once for a burst of saves.
    later(file) {
        this.changed.add(file);
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
            const files = [...this.changed];
            this.changed.clear();
            this.discover(files);
        }, 500);
    }

    // Lists the tests of files, four at a time, each by a process of its own.
    async discover(files) {
        const queue = files.slice();
        const next = async () => {
            for (let f = queue.shift(); f !== undefined; f = queue.shift())
                await this.listFile(f);
        };
        await Promise.all([next(), next(), next(), next()]);
    }

    async listFile(file) {
        if (this.listing.has(file))
            this.listing.get(file).cancel(); // an older listing of it
        if (!declaresTests(file)) {
            this.setFile(file, []);
            return;
        }
        const cancel = new vscode.CancellationTokenSource();
        this.listing.set(file, cancel);
        const root = rootOf(file);
        const tests = [];
        const r = await events(this.torkPath(), ["test", "--json", "--list", path.relative(root, file)], root, (e) => {
            if (e.event === "test")
                tests.push(e);
            else if (e.event === "error")
                this.output.appendLine("tork test --list: " + e.file + ": " + e.message);
        }, cancel.token, LISTLIMIT);
        if (this.listing.get(file) === cancel)
            this.listing.delete(file);
        if (cancel.token.isCancellationRequested)
            return;
        if (r.timedOut)
            this.output.appendLine("tork test --list: " + file + ": its top-level code did not finish in " +
                LISTLIMIT / 1000 + " s, so its tests are not listed");
        else if (r.code < 0)
            this.output.appendLine("tork test: " + r.stderr);
        this.setFile(file, r.timedOut ? [] : tests);
    }

    // The items of one file: a suite per " / " level, a test per name.
    setFile(file, tests) {
        if (tests.length === 0) {
            this.ctrl.items.delete(file);
            return;
        }
        const uri = vscode.Uri.file(file);
        const item = this.ctrl.createTestItem(file, path.basename(file), uri);
        this.meta.set(item, { file, name: null, test: false });
        for (const t of tests) {
            const parts = t.name.split(" / ");
            let parent = item;
            parts.forEach((part, i) => {
                const id = file + "::" + parts.slice(0, i + 1).join(" / ");
                let child = parent.children.get(id);
                if (!child) {
                    child = this.ctrl.createTestItem(id, part, uri);
                    this.meta.set(child, { file, name: parts.slice(0, i + 1).join(" / "), test: false });
                    parent.children.add(child);
                }
                if (i === parts.length - 1) {
                    this.meta.get(child).test = true;
                    if (t.line)
                        child.range = new vscode.Range(t.line - 1, 0, t.line - 1, 0);
                }
                parent = child;
            });
        }
        this.ctrl.items.add(item);
    }

    // The requested items as (file, filter) runs; a filter of null runs the
    // whole file.
    runsOf(req) {
        const items = req.include || [...this.ctrl.items].map(([, item]) => item);
        const excluded = new Set((req.exclude || []).map((i) => i.id));
        return items.filter((i) => !excluded.has(i.id) && this.meta.has(i)).map((i) => ({
            item: i,
            file: this.meta.get(i).file,
            filter: this.meta.get(i).name
        }));
    }

    leaves(item, out) {
        if (this.meta.get(item)?.test)
            out.push(item);
        item.children.forEach((c) => this.leaves(c, out));
        return out;
    }

    async run(req, token, forceContracts) {
        const run = this.ctrl.createTestRun(req);
        const contracts = !!forceContracts || !!vscode.workspace.getConfiguration("tork").get("checkContracts");
        for (const r of this.runsOf(req)) {
            if (token.isCancellationRequested)
                break;
            const leaves = this.leaves(r.item, []);
            leaves.forEach((t) => run.started(t));
            const byName = new Map(leaves.map((t) => [this.meta.get(t).name, t]));
            const root = rootOf(r.file);
            const args = ["test", "--json"];
            if (contracts)
                args.push("--check-contracts");
            args.push(path.relative(root, r.file));
            if (r.filter)
                args.push("--filter", r.filter);
            const seen = new Set();
            const result = await events(this.torkPath(), args, root, (e) => {
                if (e.event === "test") {
                    const t = byName.get(e.name);
                    if (!t)
                        return;
                    seen.add(t);
                    const ms = (e.seconds || 0) * 1000;
                    if (e.status === "passed") {
                        run.passed(t, ms);
                    } else if (e.status === "skipped") {
                        run.skipped(t);
                    } else {
                        run.failed(t, (e.message || "failed").split("\n").map((m) => message(m, t)), ms);
                    }
                } else if (e.event === "error") {
                    run.appendOutput(e.message.replace(/\n/g, "\r\n") + "\r\n");
                    leaves.forEach((t) => {
                        if (!seen.has(t))
                            run.errored(t, new vscode.TestMessage(e.message));
                    });
                }
            }, token);
            if (result.stderr)
                run.appendOutput(result.stderr.replace(/\n/g, "\r\n"));
        }
        run.end();
    }

    async debug(req, token) {
        for (const r of this.runsOf(req)) {
            if (token.isCancellationRequested)
                break;
            const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(r.file));
            const root = rootOf(r.file);
            // Relative to its package, a test file can import the package's
            // library targets (docs/toolchain/test.md).
            const config = {
                type: "tork",
                request: "launch",
                name: "Debug " + (r.filter || path.basename(r.file)),
                program: path.relative(root, r.file),
                cwd: root,
                test: true
            };
            if (r.filter)
                config.filter = r.filter;
            if (vscode.workspace.getConfiguration("tork").get("checkContracts"))
                config.checkContracts = true;
            await vscode.debug.startDebugging(folder, config);
        }
    }
}

// A failure message, at the file and line it names ("... (file.tork:12)").
function message(text, test) {
    const m = new vscode.TestMessage(text);
    const at = /\(([^():]+\.tork):(\d+)\)$/.exec(text);
    if (at && test.uri && path.basename(test.uri.fsPath) === at[1])
        m.location = new vscode.Location(test.uri, new vscode.Position(Number(at[2]) - 1, 0));
    return m;
}

module.exports = { Tests, rootOf };
