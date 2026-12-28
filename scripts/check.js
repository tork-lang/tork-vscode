#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0. Copyright (c) 2026 Erick Jung.
//
// Zero-dependency static validator for tork-vscode:
//   1. Syntax-checks all JavaScript files with `node --check`.
//   2. Parses and validates JSON assets (manifest, grammar, snippets, schema, config).
//   3. Verifies declared file paths and command/menu/keybinding cross-references.
//   4. Flags stale monorepo or old-version references.
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const errors = [];

function check(cond, msg) {
    if (!cond)
        errors.push(msg);
}

// 1. JS syntax check.
const jsFiles = [
    "extension.js",
    "lsp.js",
    "repl.js",
    "testing.js",
    "commands.js",
    "scripts/check.js",
    "test/session.js"
];
for (const rel of jsFiles) {
    const full = path.join(ROOT, rel);
    check(fs.existsSync(full), "missing JS file: " + rel);
    if (fs.existsSync(full)) {
        try {
            execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
        } catch (e) {
            errors.push("JS syntax error in " + rel + ": " + (e.stderr || e.message));
        }
    }
}

// 2. JSON asset parsing.
const jsonFiles = [
    "package.json",
    "language-configuration.json",
    "schemas/torkrc.schema.json",
    "snippets/tork.json",
    "syntaxes/tork.tmLanguage.json"
];
const parsed = {};
for (const rel of jsonFiles) {
    const full = path.join(ROOT, rel);
    check(fs.existsSync(full), "missing JSON file: " + rel);
    if (fs.existsSync(full)) {
        try {
            parsed[rel] = JSON.parse(fs.readFileSync(full, "utf8"));
        } catch (e) {
            errors.push("invalid JSON in " + rel + ": " + e.message);
        }
    }
}

// 3. Manifest integrity & cross-references.
const pkg = parsed["package.json"];
if (pkg) {
    check(pkg.publisher === "tork", "expected publisher 'tork', got " + JSON.stringify(pkg.publisher));
    check(/^\d+\.\d+\.\d+$/.test(pkg.version || ""), "invalid version: " + pkg.version);
    check(pkg.license === "Apache-2.0", "expected license Apache-2.0");
    check(pkg.repository && typeof pkg.repository.url === "string" && pkg.repository.url.includes("tork-lang/tork-vscode"),
        "package.json repository must reference tork-lang/tork-vscode");
    check(fs.existsSync(path.join(ROOT, "LICENSE")), "missing LICENSE file");
    check(fs.existsSync(path.join(ROOT, "README.md")), "missing README.md");
    check(fs.existsSync(path.join(ROOT, "CHANGELOG.md")), "missing CHANGELOG.md");

    const fileRefs = [pkg.main, pkg.icon];
    const c = pkg.contributes || {};
    for (const lang of c.languages || []) {
        if (lang.configuration) fileRefs.push(lang.configuration);
        if (lang.icon && lang.icon.light) fileRefs.push(lang.icon.light);
        if (lang.icon && lang.icon.dark) fileRefs.push(lang.icon.dark);
    }
    for (const g of c.grammars || []) fileRefs.push(g.path);
    for (const s of c.snippets || []) fileRefs.push(s.path);
    for (const v of c.jsonValidation || []) fileRefs.push(v.url);

    for (const rel of fileRefs) {
        if (!rel) continue;
        check(fs.existsSync(path.join(ROOT, rel)), "manifest references missing path: " + rel);
    }

    const declaredCmds = new Set((c.commands || []).map((x) => x.command));
    for (const [menuName, entries] of Object.entries(c.menus || {})) {
        check(new Set(entries.map((e) => e.command)).size === entries.length, `menu '${menuName}' lists a command twice`);
        for (const entry of entries) {
            check(declaredCmds.has(entry.command),
                `menu '${menuName}' references undeclared command '${entry.command}'`);
        }
    }
    for (const kb of c.keybindings || []) {
        check(declaredCmds.has(kb.command),
            `keybinding references undeclared command '${kb.command}'`);
    }

    const matchers = new Set((c.problemMatchers || []).map((m) => m.name));
    for (const req of ["tork", "tork-lint", "tork-syntax", "tork-aot", "tork-aot-error"]) {
        check(matchers.has(req), `missing problemMatcher '${req}'`);
    }
}

// 3b. Language & toolchain parity checks.
const grammarText = JSON.stringify(parsed["syntaxes/tork.tmLanguage.json"] || {});
check(grammarText.includes("struct"), "syntaxes/tork.tmLanguage.json must highlight 'struct'");
const snippets = parsed["snippets/tork.json"] || {};
check(Boolean(snippets.struct), "snippets/tork.json missing 'struct' snippet");
check(Boolean(snippets.forbidalloc), "snippets/tork.json missing 'forbidalloc' snippet");
const schema = parsed["schemas/torkrc.schema.json"];
const lintProps = schema && schema.properties && schema.properties.lint && schema.properties.lint.properties;
check(Boolean(lintProps && lintProps.AllocInLoop), "schemas/torkrc.schema.json missing 'AllocInLoop' (W1032)");

// 4. Stale monorepo / old-version reference scan.
const staleRe = /erickjung|editors\/vscode|\b0\.1\.0\b|\b0\.1\.1\b/;
const skipDirs = new Set([".git", "build", "node_modules"]);
const skipFiles = new Set(["scripts/check.js"]);

function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            walk(full);
            continue;
        }
        if (!/\.(js|json|md|sh|yml|yaml)$/.test(ent.name)) continue;
        const rel = path.relative(ROOT, full).split(path.sep).join("/");
        if (skipFiles.has(rel)) continue;
        const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
            if (staleRe.test(line))
                errors.push(`stale reference in ${rel}:${idx + 1}: ${line.trim()}`);
        });
    }
}
walk(ROOT);

if (errors.length > 0) {
    console.error("tork-vscode check failed:\n  - " + errors.join("\n  - "));
    process.exit(1);
}
console.log(`tork-vscode check ok: ${jsFiles.length} JS files, ${jsonFiles.length} JSON assets, manifest cross-refs, 0 stale refs`);
