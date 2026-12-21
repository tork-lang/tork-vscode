// The language client (docs/toolchain/README.md): runs `tork lsp` and maps VS
// Code's providers to its requests (docs/toolchain/lsp.md). It only moves
// messages; every answer comes from the tork command.
const vscode = require("vscode");
const cp = require("child_process");

const selector = [{ language: "tork", scheme: "file" }, { language: "tork", scheme: "untitled" }];

// Recent unexpected crash timestamps to cap automatic restarts (3 in 60 s).
const crashTimes = [];
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60000;

class Client {
    constructor(tork, root, output, onStateChange) {
        this.output = output;
        this.onStateChange = onStateChange || (() => {});
        this.nextId = 1;
        this.pending = new Map();
        this.buffer = Buffer.alloc(0);
        this.diagnostics = vscode.languages.createDiagnosticCollection("tork");
        this.disposables = [];
        this.capabilities = {};
        this.stopping = false;
        // Fired after diagnostics are published: a check finished, so semantic
        // tokens and inlay hints may have changed, also in documents that
        // import the edited one.
        this.checked = new vscode.EventEmitter();
        this.proc = cp.spawn(tork, ["lsp"], { cwd: root || undefined, stdio: ["pipe", "pipe", "pipe"] });
        if (this.proc.stdin)
            this.proc.stdin.on("error", () => {});
        this.proc.stdout.on("data", (chunk) => this.receive(chunk));
        this.proc.stderr.on("data", (chunk) => output.append(chunk.toString()));
        const gone = (why, code, errCode) => {
            if (!this.proc)
                return;
            this.proc = null;
            for (const p of this.pending.values())
                p.reject(new Error("tork lsp: " + why));
            this.pending.clear();
            if (this.stopping)
                return;
            output.appendLine("tork lsp: " + why);
            if (errCode === "ENOENT") {
                this.onStateChange("error", "'" + tork + "' not found");
                vscode.window.showErrorMessage(
                    "Could not start Tork language server ('" + tork + "' not found).",
                    "Configure tork.path"
                ).then((pick) => {
                    if (pick)
                        vscode.commands.executeCommand("workbench.action.openSettings", "tork.path");
                });
                return;
            }
            if (code !== 0) {
                const now = Date.now();
                while (crashTimes.length && now - crashTimes[0] > RESTART_WINDOW_MS)
                    crashTimes.shift();
                crashTimes.push(now);
                if (crashTimes.length <= MAX_RESTARTS) {
                    this.onStateChange("starting", "restarting after exit");
                    setTimeout(() => vscode.commands.executeCommand("tork.restartServer"), 500);
                } else {
                    this.onStateChange("error", why);
                    vscode.window.showErrorMessage(
                        "Tork language server stopped repeatedly (" + why + ").",
                        "Restart Server", "Show Output"
                    ).then((pick) => {
                        if (pick === "Restart Server") {
                            crashTimes.length = 0;
                            vscode.commands.executeCommand("tork.restartServer");
                        } else if (pick === "Show Output") {
                            output.show(true);
                        }
                    });
                }
            } else {
                this.onStateChange("stopped");
            }
        };
        this.proc.on("error", (e) => gone(e.message, -1, e.code));
        this.proc.on("exit", (code) => gone("exited with " + code, code));
    }

    send(message) {
        if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed)
            return;
        try {
            const body = Buffer.from(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, message)), "utf8");
            this.proc.stdin.write("Content-Length: " + body.length + "\r\n\r\n");
            this.proc.stdin.write(body);
        } catch (e) {
            // process exited mid-write
        }
    }

    request(method, params) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            if (!this.proc)
                return reject(new Error("tork lsp is not running"));
            this.pending.set(id, { resolve, reject });
            this.send({ id, method, params });
        });
    }

    notify(method, params) {
        this.send({ method, params });
    }

    // Content-Length framing: messages may arrive split or several at once.
    receive(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        for (;;) {
            const end = this.buffer.indexOf("\r\n\r\n");
            if (end < 0)
                return;
            const m = /Content-Length:\s*(\d+)/i.exec(this.buffer.slice(0, end).toString("ascii"));
            const length = m ? Number(m[1]) : 0;
            if (this.buffer.length < end + 4 + length)
                return;
            const body = this.buffer.slice(end + 4, end + 4 + length).toString("utf8");
            this.buffer = this.buffer.slice(end + 4 + length);
            let message;
            try {
                message = JSON.parse(body);
            } catch (e) {
                this.output.appendLine("tork lsp: bad message: " + body);
                continue;
            }
            this.dispatch(message);
        }
    }

    dispatch(message) {
        if (message.id !== undefined && !message.method) {
            const p = this.pending.get(message.id);
            if (!p)
                return;
            this.pending.delete(message.id);
            if (message.error)
                p.reject(new Error(message.error.message));
            else
                p.resolve(message.result);
        } else if (message.method === "textDocument/publishDiagnostics") {
            const uri = vscode.Uri.parse(message.params.uri);
            this.diagnostics.set(uri, message.params.diagnostics.map(diagnostic));
            this.checked.fire();
        } else if (message.method === "window/logMessage") {
            // An analysis that failed, such as a .torkrc that cannot be read.
            const text = message.params && message.params.message;
            this.output.appendLine("tork lsp: " + text);
            if (message.params && message.params.type === 1)
                vscode.window.setStatusBarMessage("$(warning) tork lsp: " + text, 15000);
        } else if (message.id !== undefined) {
            // A request from the server that the client does not serve.
            this.send({ id: message.id, error: { code: -32601, message: "unsupported" } });
        }
    }

    async stop() {
        this.stopping = true;
        const proc = this.proc;
        if (proc) {
            try {
                await Promise.race([this.request("shutdown", null), new Promise((r) => setTimeout(r, 1000))]);
            } catch (e) {
                // already gone
            }
            this.notify("exit", null);
            this.proc = null;
            setTimeout(() => {
                try {
                    if (proc.exitCode === null && !proc.killed)
                        proc.kill("SIGKILL");
                } catch (e) {
                    // already exited
                }
            }, 250);
        }
        this.diagnostics.dispose();
        this.checked.dispose();
        for (const d of this.disposables)
            d.dispose();
    }

    // tork/explain (docs/toolchain/lsp.md): what the checker knows at a
    // position, the data of tork check's explain.response.
    explain(doc, pos, code) {
        const params = at(doc, pos);
        if (code)
            params.code = code;
        return this.request("tork/explain", params);
    }
}

// Protocol values to VS Code's and back. Positions are UTF-16 on both sides.
const position = (p) => new vscode.Position(p.line, p.character);
const range = (r) => new vscode.Range(position(r.start), position(r.end));
const location = (l) => new vscode.Location(vscode.Uri.parse(l.uri), range(l.range));
const textEdit = (e) => new vscode.TextEdit(range(e.range), e.newText);
const severities = [null, vscode.DiagnosticSeverity.Error, vscode.DiagnosticSeverity.Warning,
    vscode.DiagnosticSeverity.Information, vscode.DiagnosticSeverity.Hint];

function diagnostic(d) {
    const out = new vscode.Diagnostic(range(d.range), d.message, severities[d.severity] ?? vscode.DiagnosticSeverity.Error);
    out.source = d.source || "tork";
    if (d.code !== undefined)
        out.code = d.code;
    // The evidence of a type error, with its label ("declared here").
    if (d.relatedInformation)
        out.relatedInformation = d.relatedInformation.map((r) =>
            new vscode.DiagnosticRelatedInformation(location(r.location), r.message));
    if (d.tags)
        out.tags = d.tags.map((t) => (t === 1 ? vscode.DiagnosticTag.Unnecessary : vscode.DiagnosticTag.Deprecated));
    return out;
}

function markup(c) {
    if (c === undefined || c === null)
        return undefined;
    if (typeof c === "string")
        return new vscode.MarkdownString(c);
    if (c.kind === "markdown")
        return new vscode.MarkdownString(c.value);
    return c.value;
}

function completion(item) {
    // The protocol's kinds start at 1; VS Code's enum has the same order from 0.
    const out = new vscode.CompletionItem(item.label, item.kind ? item.kind - 1 : undefined);
    out.detail = item.detail;
    out.documentation = markup(item.documentation);
    if (item.sortText)
        out.sortText = item.sortText;
    if (item.filterText)
        out.filterText = item.filterText;
    if (item.insertText)
        out.insertText = item.insertTextFormat === 2 ? new vscode.SnippetString(item.insertText) : item.insertText;
    if (item.additionalTextEdits)
        out.additionalTextEdits = item.additionalTextEdits.map(textEdit);
    return out;
}

// VS Code's enums (SymbolKind, DocumentHighlightKind) have the protocol's
// order from 0.
function documentSymbol(s) {
    const out = new vscode.DocumentSymbol(s.name, s.detail || "", s.kind - 1, range(s.range), range(s.selectionRange));
    out.children = (s.children || []).map(documentSymbol);
    return out;
}

function workspaceEdit(e) {
    const edit = new vscode.WorkspaceEdit();
    for (const [uri, edits] of Object.entries((e && e.changes) || {}))
        edit.set(vscode.Uri.parse(uri), edits.map(textEdit));
    return edit;
}

const lspPosition = (p) => ({ line: p.line, character: p.character });
const lspRange = (r) => ({ start: lspPosition(r.start), end: lspPosition(r.end) });
const lspSeverity = (s) => severities.indexOf(s);

const textDocument = (doc) => ({ uri: doc.uri.toString() });
const at = (doc, pos) => ({ textDocument: textDocument(doc), position: { line: pos.line, character: pos.character } });

const fixAll = vscode.CodeActionKind.SourceFixAll.append("tork");

function isTork(doc) {
    return doc.languageId === "tork";
}

// Runs a provider request safely: if the server is stopped or restarting,
// return fallback instead of leaking unhandled rejections to VS Code.
async function safe(ready, fallback, fn) {
    try {
        await ready;
        return await fn();
    } catch (e) {
        if (e instanceof vscode.CancellationError)
            throw e;
        return fallback;
    }
}

// Starts a client; stop() removes everything it registered.
function start(tork, output, onStateChange) {
    const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    const root = folder ? folder.uri.fsPath : null;
    const client = new Client(tork, root, output, onStateChange);
    const ready = client.request("initialize", {
        processId: process.pid,
        rootUri: folder ? folder.uri.toString() : null,
        rootPath: root,
        capabilities: {}
    }).then((r) => {
        client.capabilities = (r && r.capabilities) || {};
        client.notify("initialized", {});
        features(client, ready);
        client.onStateChange("ready");
    });
    client.ready = ready;
    ready.catch(() => {}); // a failed start is reported in the output channel & status bar

    const open = (doc) => {
        if (isTork(doc))
            ready.then(() => client.notify("textDocument/didOpen", {
                textDocument: { uri: doc.uri.toString(), languageId: "tork", version: doc.version, text: doc.getText() }
            })).catch(() => {});
    };
    vscode.workspace.textDocuments.forEach(open);
    client.disposables.push(
        vscode.workspace.onDidOpenTextDocument(open),
        vscode.workspace.onDidChangeTextDocument((e) => {
            if (isTork(e.document) && e.contentChanges.length > 0)
                ready.then(() => client.notify("textDocument/didChange", {
                    textDocument: { uri: e.document.uri.toString(), version: e.document.version },
                    contentChanges: [{ text: e.document.getText() }]
                })).catch(() => {});
        }),
        vscode.workspace.onDidSaveTextDocument((doc) => {
            if (isTork(doc))
                ready.then(() => client.notify("textDocument/didSave", { textDocument: textDocument(doc) })).catch(() => {});
        }),
        vscode.workspace.onDidCloseTextDocument((doc) => {
            if (isTork(doc)) {
                ready.then(() => client.notify("textDocument/didClose", { textDocument: textDocument(doc) })).catch(() => {});
                client.diagnostics.delete(doc.uri);
            }
        }),
        watched(client, ready),
        vscode.languages.registerHoverProvider(selector, {
            provideHover: (doc, pos) => safe(ready, null, async () => {
                const r = await client.request("textDocument/hover", at(doc, pos));
                return r ? new vscode.Hover(markup(r.contents), r.range ? range(r.range) : undefined) : null;
            })
        }),
        vscode.languages.registerDefinitionProvider(selector, {
            provideDefinition: (doc, pos) => safe(ready, null, async () => {
                const r = await client.request("textDocument/definition", at(doc, pos));
                if (!r)
                    return null;
                return Array.isArray(r) ? r.map(location) : location(r);
            })
        }),
        vscode.languages.registerRenameProvider(selector, {
            provideRenameEdits: (doc, pos, newName) => safe(ready, null, async () =>
                workspaceEdit(await client.request("textDocument/rename", Object.assign(at(doc, pos), { newName }))))
        }),
        vscode.languages.registerSignatureHelpProvider(selector, {
            provideSignatureHelp: (doc, pos) => safe(ready, null, async () => {
                const r = await client.request("textDocument/signatureHelp", at(doc, pos));
                if (!r || !r.signatures || r.signatures.length === 0)
                    return null;
                const help = new vscode.SignatureHelp();
                help.signatures = r.signatures.map((s) => {
                    const info = new vscode.SignatureInformation(s.label, markup(s.documentation));
                    info.parameters = (s.parameters || []).map((p) => new vscode.ParameterInformation(p.label));
                    return info;
                });
                help.activeSignature = r.activeSignature || 0;
                help.activeParameter = r.activeParameter || 0;
                return help;
            })
        }, { triggerCharacters: ["(", ","], retriggerCharacters: [","] }),
        vscode.languages.registerReferenceProvider(selector, {
            provideReferences: (doc, pos, context) => safe(ready, [], async () => {
                const r = await client.request("textDocument/references",
                    Object.assign(at(doc, pos), { context: { includeDeclaration: context.includeDeclaration } }));
                return (r || []).map(location);
            })
        }),
        vscode.languages.registerDocumentHighlightProvider(selector, {
            provideDocumentHighlights: (doc, pos) => safe(ready, [], async () => {
                const r = await client.request("textDocument/documentHighlight", at(doc, pos));
                return (r || []).map((h) => new vscode.DocumentHighlight(range(h.range), h.kind ? h.kind - 1 : undefined));
            })
        }),
        vscode.languages.registerDocumentSymbolProvider(selector, {
            provideDocumentSymbols: (doc) => safe(ready, [], async () => {
                const r = await client.request("textDocument/documentSymbol", { textDocument: textDocument(doc) });
                return (r || []).map(documentSymbol);
            })
        }),
        vscode.languages.registerWorkspaceSymbolProvider({
            provideWorkspaceSymbols: (query) => safe(ready, [], async () => {
                const r = await client.request("workspace/symbol", { query });
                return (r || []).map((s) => new vscode.SymbolInformation(s.name, s.kind - 1, s.containerName || "",
                    location(s.location)));
            })
        }),
        vscode.languages.registerFoldingRangeProvider(selector, {
            provideFoldingRanges: (doc) => safe(ready, [], async () => {
                const r = await client.request("textDocument/foldingRange", { textDocument: textDocument(doc) });
                const kinds = { comment: vscode.FoldingRangeKind.Comment, imports: vscode.FoldingRangeKind.Imports };
                return (r || []).map((f) => new vscode.FoldingRange(f.startLine, f.endLine, kinds[f.kind]));
            })
        }),
        vscode.languages.registerCodeActionsProvider(selector, {
            provideCodeActions: (doc, r, context) => safe(ready, [], async () => {
                // The server matches each fix by the diagnostic's code.
                const diagnostics = context.diagnostics.filter((d) => d.code !== undefined);
                const only = context.only ? [context.only.value] : undefined;
                const quick = !context.only || context.only.contains(vscode.CodeActionKind.QuickFix);
                if (diagnostics.length === 0 && !(context.only && fixAll.intersects(context.only)))
                    return [];
                const actions = await client.request("textDocument/codeAction", {
                    textDocument: textDocument(doc),
                    range: lspRange(r),
                    context: Object.assign({ diagnostics: diagnostics.map((d) => ({ range: lspRange(d.range), code: d.code,
                        severity: lspSeverity(d.severity), message: d.message })) }, only ? { only } : {})
                });
                const out = (actions || []).map((a) => {
                    const kind = a.kind === "source.fixAll.tork" ? fixAll : vscode.CodeActionKind.QuickFix;
                    const action = new vscode.CodeAction(a.title, kind);
                    action.edit = workspaceEdit(a.edit);
                    action.isPreferred = !!a.isPreferred;
                    return action;
                });
                // "Explain E1001": the checker's evidence for an error, from tork/explain.
                if (quick && client.capabilities.experimental && client.capabilities.experimental.torkExplain)
                    for (const d of diagnostics)
                        if (String(d.code).startsWith("E")) {
                            const action = new vscode.CodeAction("Explain " + d.code, vscode.CodeActionKind.Empty);
                            action.command = { title: action.title, command: "tork.explain",
                                arguments: [doc.uri, d.range.start, String(d.code)] };
                            out.push(action);
                        }
                return out;
            })
        }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, fixAll, vscode.CodeActionKind.Empty] }),
        vscode.languages.registerDocumentFormattingEditProvider(selector, {
            provideDocumentFormattingEdits: (doc, options) => safe(ready, [], async () => {
                const r = await client.request("textDocument/formatting", {
                    textDocument: textDocument(doc),
                    options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces }
                });
                return (r || []).map(textEdit);
            })
        })
    );
    return client;
}

// .torkrc and Package.tork changes reach the server as they happen, not
// only when a .tork file is saved.
function watched(client, ready) {
    const watcher = vscode.workspace.createFileSystemWatcher("**/{.torkrc,Package.tork}");
    const changed = (type) => (uri) => ready.then(() =>
        client.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: uri.toString(), type }] })).catch(() => {});
    watcher.onDidCreate(changed(1));
    watcher.onDidChange(changed(2));
    watcher.onDidDelete(changed(3));
    return watcher;
}

// The providers of capabilities advertised by the server (triggerCharacters,
// inlay hints, semantic tokens): an older tork keeps working without them.
function features(client, ready) {
    const caps = client.capabilities;
    const triggers = (caps.completionProvider && Array.isArray(caps.completionProvider.triggerCharacters) &&
        caps.completionProvider.triggerCharacters.length) ? caps.completionProvider.triggerCharacters : [".", "@"];
    client.disposables.push(vscode.languages.registerCompletionItemProvider(selector, {
        provideCompletionItems: (doc, pos) => safe(ready, [], async () => {
            const r = await client.request("textDocument/completion", at(doc, pos));
            if (!r)
                return [];
            const items = Array.isArray(r) ? r : r.items;
            return new vscode.CompletionList(items.map(completion), !!r.isIncomplete);
        })
    }, ...triggers));
    if (caps.inlayHintProvider)
        client.disposables.push(vscode.languages.registerInlayHintsProvider(selector, {
            onDidChangeInlayHints: client.checked.event,
            provideInlayHints: (doc, r) => safe(ready, [], async () => {
                const hints = await client.request("textDocument/inlayHint", { textDocument: textDocument(doc), range: lspRange(r) });
                return (hints || []).map((h) => {
                    const hint = new vscode.InlayHint(position(h.position), h.label,
                        h.kind === 1 ? vscode.InlayHintKind.Type : vscode.InlayHintKind.Parameter);
                    hint.paddingLeft = !!h.paddingLeft;
                    hint.paddingRight = !!h.paddingRight;
                    return hint;
                });
            })
        }));
    if (caps.semanticTokensProvider && caps.semanticTokensProvider.legend) {
        const l = caps.semanticTokensProvider.legend;
        const legend = new vscode.SemanticTokensLegend(l.tokenTypes, l.tokenModifiers);
        client.disposables.push(vscode.languages.registerDocumentSemanticTokensProvider(selector, {
            onDidChangeSemanticTokens: client.checked.event,
            provideDocumentSemanticTokens: (doc) => safe(ready, null, async () => {
                const r = await client.request("textDocument/semanticTokens/full", { textDocument: textDocument(doc) });
                // A document whose check stopped has none: keep what it showed.
                if (!r)
                    throw new vscode.CancellationError();
                return new vscode.SemanticTokens(new Uint32Array(r.data));
            })
        }, legend));
    }
}

module.exports = { start };
