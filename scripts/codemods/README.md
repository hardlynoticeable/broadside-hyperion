# Codemods

Zero-dependency Node scripts for mechanical renames. Both are dry runs unless `--apply` is given.

## rename-tokens.mjs

```
node scripts/codemods/rename-tokens.mjs --map map.json [--apply] [--report out.json] [--docs] [--files src/,public/js/]
```

Files come from `git ls-files --cached --others --exclude-standard`, limited to `src`, `shared`, `public/js`, `public/*.html`, `public/css`, `public/sw.js`, `tests`, `scripts` (`.js`/`.mjs`), plus `AGENTS.md` and `docs/voice-alerts.md` with `--docs`. Vendor, `*-model-data.js`, `plans/`, `docs/infrastructure-audit.md`, `scripts/codemods/` and the codemod test are always skipped. `--files` further restricts by path prefix.

Map format:

```json
{ "entries": [ { "from": "X", "to": "Y", "mode": "ident", "receivers": "(modules|cfg\\.modules)", "files": ["src/"], "optional": false } ],
  "deny": [ { "file": "src/a.js", "lineIncludes": "text" } ] }
```

Modes: `ident` (identifier boundaries), `dash` (also not next to `-`), `quoted` (`'X'`, `"X"`, backtick), `key` (object key, bare or quoted, after line start / `{` / `,`), `prop` (`.X`, optional `receivers` regex matched against the text before the dot; `?.` supported), `attr` (`value="X"` / `data-*="X"`), `guardedKey` (like `key` but only on lines with a `helm:`/`engineer:`/`gunnery:`/`engineering:` key or a module id), `literal` (plain substring).

Entries apply longest `from` first, line by line; `deny` skips whole lines. Case sensitive. CRLF/LF is preserved. A non-optional entry with zero matches exits 2 and, with `--apply`, writes nothing.

Idempotency: a second run changes nothing unless a `to` value still matches some entry's pattern (for example `to` contains `from` as an identifier, or an entry's `to` is another entry's `from`). Avoid such chains.

## split-imports.mjs

```
node scripts/codemods/split-imports.mjs --from dreadnought-spec.js --to turret-math.js,yamato-spec.js [--apply]
```

Rewrites `import { ... } from '<prefix>/<from>'` and `export { ... } from` (multi-line, `as` aliases) into one statement per target in `public/js/`, keeping prefix and quote style. Export names come from `export const|function|class` and `export { }` in the targets (first listed target wins on overlap). Unknown names, `import * as`, `export *` and dynamic imports are reported as errors; with errors nothing is written (exit 2).

Tests: `npx vitest run tests/scripts/codemods.test.js`.

These scripts were used for the 2026-12 naming refactor (hull ids, module and constant renames) and are kept for future renames.
