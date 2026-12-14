#!/usr/bin/env node
// Token rename codemod. See scripts/codemods/README.md.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const INCLUDE_PATTERNS = [
  /^src\/.*\.js$/,
  /^shared\/.*\.js$/,
  /^public\/js\/.*\.js$/,
  /^public\/[^/]+\.html$/,
  /^public\/css\/[^/]+\.css$/,
  /^public\/sw\.js$/,
  /^tests\/.*\.js$/,
  /^scripts\/.*\.(mjs|js)$/,
];
const DOC_FILES = ['AGENTS.md', 'docs/voice-alerts.md'];
const EXCLUDE_PATTERNS = [
  /^public\/vendor\//,
  /^public\/js\/[^/]*-model-data\.js$/,
  /^plans\//,
  /^docs\/infrastructure-audit\.md$/,
  /(^|\/)node_modules\//,
  /^scripts\/codemods\//,
  /^tests\/scripts\/codemods\.test\.js$/,
];

export function listTargetFiles({ docs = false, cwd = REPO_ROOT } = {}) {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  const seen = new Set();
  const out = [];
  for (const raw of r.stdout.split(/\r?\n/)) {
    const f = raw.trim().replace(/\\/g, '/');
    if (!f || seen.has(f)) continue;
    seen.add(f);
    if (EXCLUDE_PATTERNS.some((re) => re.test(f))) continue;
    const included = INCLUDE_PATTERNS.some((re) => re.test(f)) || (docs && DOC_FILES.includes(f));
    if (!included) continue;
    if (!existsSync(path.join(cwd, f))) continue;
    out.push(f);
  }
  return out.sort();
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MODES = new Set(['ident', 'dash', 'quoted', 'key', 'prop', 'attr', 'guardedKey', 'literal']);
const GUARD_KEYS = /['"]?\b(?:helm|engineer|gunnery|engineering)\b['"]?\s*:/;
const GUARD_MODULES = /\b(?:heavy_torpedoes|emp_torpedoes|swarm_missiles|standard_drones|turbo_drones|capacitor_batteries)\b/;

function keyRegex(from) {
  return new RegExp(`(^\\s*|[{,]\\s*)(['"]?)${esc(from)}\\2(?=\\s*:(?!:))`, 'g');
}

/** Returns { line, count } after applying one entry to one line. */
function applyEntryToLine(line, entry) {
  const { from, to, mode } = entry;
  let count = 0;
  let out = line;
  switch (mode) {
    case 'ident':
      out = line.replace(new RegExp(`(?<![A-Za-z0-9_$])${esc(from)}(?![A-Za-z0-9_$])`, 'g'), () => (count++, to));
      break;
    case 'dash':
      out = line.replace(
        new RegExp(`(?<![A-Za-z0-9_$-])${esc(from)}(?![A-Za-z0-9_$-])`, 'g'),
        () => (count++, to),
      );
      break;
    case 'quoted':
      out = line.replace(new RegExp(`(['"\`])${esc(from)}\\1`, 'g'), (m, q) => (count++, `${q}${to}${q}`));
      break;
    case 'guardedKey':
      if (!GUARD_KEYS.test(line) && !GUARD_MODULES.test(line)) return { line, count: 0 };
    // falls through
    case 'key':
      out = line.replace(keyRegex(from), (m, pre, q) => (count++, `${pre}${q}${to}${q}`));
      break;
    case 'prop': {
      const recRe = entry.receivers ? new RegExp(`(?:${entry.receivers})$`) : null;
      out = line.replace(new RegExp(`(\\??)\\.${esc(from)}(?![A-Za-z0-9_$])`, 'g'), (m, q, offset) => {
        if (recRe && !recRe.test(line.slice(0, offset))) return m;
        count++;
        return `${q}.${to}`;
      });
      break;
    }
    case 'attr':
      out = line.replace(
        new RegExp(`(?<![A-Za-z0-9_-])(value|data-[a-z-]+)="${esc(from)}"`, 'g'),
        (m, a) => (count++, `${a}="${to}"`),
      );
      break;
    case 'literal':
      if (from && line.includes(from)) {
        const parts = line.split(from);
        count = parts.length - 1;
        out = parts.join(to);
      }
      break;
    default:
      throw new Error(`Unknown mode "${mode}" for entry ${from}`);
  }
  return { line: out, count };
}

export function validateMap(map) {
  if (!map || !Array.isArray(map.entries)) throw new Error('map.entries must be an array');
  for (const e of map.entries) {
    if (typeof e.from !== 'string' || !e.from || typeof e.to !== 'string') throw new Error(`Bad entry: ${JSON.stringify(e)}`);
    if (!MODES.has(e.mode)) throw new Error(`Unknown mode "${e.mode}" for ${e.from}`);
  }
}

/**
 * Apply map to text. counts is keyed by `from` (summed across entries with the same from);
 * entryCounts is aligned with map.entries (original order).
 */
export function applyMapToText(text, filePath, map) {
  const entries = map.entries.map((e, i) => ({ ...e, _i: i }));
  const order = entries
    .filter((e) => !e.files || e.files.length === 0 || e.files.some((p) => filePath.startsWith(p)))
    .sort((a, b) => b.from.length - a.from.length || a._i - b._i);
  const deny = (map.deny || []).filter((d) => d.file === filePath);
  const counts = {};
  const entryCounts = new Array(map.entries.length).fill(0);
  const parts = text.split(/(\r\n|\n)/); // odd indexes are separators (kept verbatim)
  for (let i = 0; i < parts.length; i += 2) {
    let line = parts[i];
    if (deny.some((d) => line.includes(d.lineIncludes))) continue;
    for (const e of order) {
      const r = applyEntryToLine(line, e);
      if (r.count) {
        line = r.line;
        counts[e.from] = (counts[e.from] || 0) + r.count;
        entryCounts[e._i] += r.count;
      }
    }
    parts[i] = line;
  }
  return { text: parts.join(''), counts, entryCounts };
}

function parseArgs(argv) {
  const a = { apply: false, docs: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--apply') a.apply = true;
    else if (k === '--docs') a.docs = true;
    else if (k === '--map') a.map = argv[++i];
    else if (k === '--report') a.report = argv[++i];
    else if (k === '--files') a.files = argv[++i];
    else throw new Error(`Unknown argument ${k}`);
  }
  if (!a.map) throw new Error('--map <file.json> is required');
  return a;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const map = JSON.parse(readFileSync(args.map, 'utf8'));
  validateMap(map);
  let files = listTargetFiles({ docs: args.docs });
  if (args.files) {
    const prefixes = args.files.split(',').map((s) => s.trim()).filter(Boolean);
    files = files.filter((f) => prefixes.some((p) => f.startsWith(p)));
  }
  const totals = map.entries.map(() => 0);
  const perFile = map.entries.map(() => ({}));
  const changed = [];
  for (const f of files) {
    const abs = path.join(REPO_ROOT, f);
    const src = readFileSync(abs, 'utf8');
    const r = applyMapToText(src, f, map);
    r.entryCounts.forEach((c, i) => {
      if (c) {
        totals[i] += c;
        perFile[i][f] = c;
      }
    });
    if (r.text !== src) changed.push({ f, abs, text: r.text });
  }
  const report = {
    apply: args.apply,
    filesScanned: files.length,
    filesChanged: changed.length,
    entries: map.entries.map((e, i) => ({
      from: e.from, to: e.to, mode: e.mode, optional: !!e.optional, total: totals[i], files: perFile[i],
    })),
  };
  const missing = report.entries.filter((e) => !e.optional && e.total === 0);
  for (const e of report.entries) console.log(`${String(e.total).padStart(6)}  ${e.mode.padEnd(10)} ${e.from} -> ${e.to}  (${Object.keys(e.files).length} files)`);
  console.log(`scanned ${files.length} files, ${changed.length} would change${args.apply ? ' (applying)' : ' (dry run)'}`);
  if (args.report) writeFileSync(args.report, JSON.stringify(report, null, 2));
  if (missing.length) {
    console.error(`ERROR: ${missing.length} non-optional entr${missing.length === 1 ? 'y' : 'ies'} matched 0 times:`);
    for (const e of missing) console.error(`  ${e.mode} ${e.from}`);
    if (args.apply) console.error('Nothing written.');
    process.exit(2);
  }
  if (args.apply) {
    for (const c of changed) writeFileSync(c.abs, c.text);
    console.log(`wrote ${changed.length} files`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
