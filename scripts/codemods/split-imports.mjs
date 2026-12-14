#!/usr/bin/env node
// Splits imports/re-exports of one module into imports of several target modules by export membership.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listTargetFiles } from './rename-tokens.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Names exported by a module source text. */
export function parseExports(source) {
  const names = new Set();
  const decl = /export\s+(?:async\s+)?(?:const|let|var|function\s*\*?|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = decl.exec(source))) names.add(m[1]);
  const lists = /export\s*\{([^}]*)\}/g;
  while ((m = lists.exec(source))) {
    for (const spec of parseSpecifiers(m[1])) names.add(spec.alias || spec.name);
  }
  return names;
}

function parseSpecifiers(body) {
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  return clean
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(s);
      return mm ? { name: mm[1], alias: mm[2] || null, raw: s } : { name: s, alias: null, raw: s, bad: true };
    });
}

export function splitImportsInText(text, { fromBase, targets }) {
  const errors = [];
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const spec = `(?<q>['"])((?:[^'"\\n]*/)?)${esc(fromBase)}\\k<q>`;

  const listRe = new RegExp(`\\b(import|export)\\s*\\{([^}]*)\\}\\s*from\\s*${spec}`, 'g');
  let out = text.replace(listRe, (m, kw, body, q, prefix, offset) => {
    const specs = parseSpecifiers(body);
    const groups = targets.map(() => []);
    let failed = false;
    for (const s of specs) {
      const idx = s.bad ? -1 : targets.findIndex((t) => t.exports.has(s.name));
      if (idx < 0) {
        errors.push(`unknown export "${s.name}" imported from ${fromBase}`);
        failed = true;
      } else groups[idx].push(s.raw);
    }
    if (failed) return m;
    const semi = text[offset + m.length] === ';' ? ';' : '';
    const stmts = [];
    targets.forEach((t, i) => {
      if (groups[i].length) stmts.push(`${kw} { ${groups[i].join(', ')} } from ${q}${prefix}${t.base}${q}`);
    });
    return stmts.join(`${semi}${nl}`);
  });

  const nsRe = new RegExp(`\\bimport\\s*\\*\\s*as\\s+[A-Za-z_$][\\w$]*\\s*from\\s*${spec}`, 'g');
  for (const m of out.matchAll(nsRe)) errors.push(`namespace import needs manual fix: ${m[0]}`);
  const dynRe = new RegExp(`\\bimport\\s*\\(\\s*${spec}`, 'g');
  for (const m of out.matchAll(dynRe)) errors.push(`dynamic import needs manual fix: ${m[0]}`);
  const starRe = new RegExp(`\\bexport\\s*\\*\\s*from\\s*${spec}`, 'g');
  for (const m of out.matchAll(starRe)) errors.push(`export * needs manual fix: ${m[0]}`);

  return { text: out, errors, changed: out !== text };
}

function main() {
  const argv = process.argv.slice(2);
  const a = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from') a.from = argv[++i];
    else if (argv[i] === '--to') a.to = argv[++i];
    else if (argv[i] === '--apply') a.apply = true;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  if (!a.from || !a.to) throw new Error('--from <file.js> and --to <a.js,b.js> are required');
  const targets = a.to.split(',').map((s) => s.trim()).filter(Boolean).map((base) => ({
    base,
    exports: parseExports(readFileSync(path.join(REPO_ROOT, 'public', 'js', base), 'utf8')),
  }));
  const files = listTargetFiles({ docs: false });
  const allErrors = [];
  const changes = [];
  for (const f of files) {
    const abs = path.join(REPO_ROOT, f);
    const src = readFileSync(abs, 'utf8');
    if (!src.includes(a.from)) continue;
    const r = splitImportsInText(src, { fromBase: a.from, targets });
    for (const e of r.errors) allErrors.push(`${f}: ${e}`);
    if (r.changed) changes.push({ f, abs, text: r.text });
  }
  console.log(`${changes.length} files ${a.apply ? 'to write' : 'would change'}`);
  for (const c of changes) console.log(`  ${c.f}`);
  if (allErrors.length) {
    console.error('ERRORS:');
    for (const e of allErrors) console.error(`  ${e}`);
    if (a.apply) console.error('Nothing written.');
    process.exit(2);
  }
  if (a.apply) for (const c of changes) writeFileSync(c.abs, c.text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
