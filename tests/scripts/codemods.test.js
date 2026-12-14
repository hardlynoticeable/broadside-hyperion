import { describe, it, expect } from 'vitest';
import { applyMapToText, listTargetFiles } from '../../scripts/codemods/rename-tokens.mjs';
import { splitImportsInText, parseExports } from '../../scripts/codemods/split-imports.mjs';

const run = (text, entries, extra = {}, file = 'src/a.js') => applyMapToText(text, file, { entries, deny: [], ...extra });

describe('rename-tokens modes', () => {
  it('ident respects identifier boundaries', () => {
    const r = run('foo(Foo, FooBar, xFoo, $Foo, Foo2, Foo)', [{ from: 'Foo', to: 'Baz', mode: 'ident' }]);
    expect(r.text).toBe('foo(Baz, FooBar, xFoo, $Foo, Foo2, Baz)');
    expect(r.counts.Foo).toBe(2);
  });

  it('dash also forbids hyphen neighbours', () => {
    const r = run('id="console-weapons" a console-weapons-foo x-console-weapons', [
      { from: 'console-weapons', to: 'console-gunnery', mode: 'dash' },
    ]);
    expect(r.text).toBe('id="console-gunnery" a console-weapons-foo x-console-weapons');
  });

  it('quoted keeps quotes and needs exact match', () => {
    const r = run(`a('weapons') b("weapons") c(\`weapons\`) d('weaponsX') e('weapons")`, [
      { from: 'weapons', to: 'gunnery', mode: 'quoted' },
    ]);
    expect(r.text).toBe(`a('gunnery') b("gunnery") c(\`gunnery\`) d('weaponsX') e('weapons")`);
  });

  it('key hits object keys but not ternaries or ::', () => {
    const e = [{ from: 'weapons', to: 'gunnery', mode: 'key' }];
    expect(run('const o = { weapons: 1, "weapons": 2, \'weapons\' : 3 };', e).text).toBe(
      'const o = { gunnery: 1, "gunnery": 2, \'gunnery\' : 3 };',
    );
    expect(run('  weapons: 1,', e).text).toBe('  gunnery: 1,');
    expect(run('const x = a ? weapons : b;', e).text).toBe('const x = a ? weapons : b;');
    expect(run('a.weapons: 1; { weapons:: 1 }', e).text).toBe('a.weapons: 1; { weapons:: 1 }');
  });

  it('prop with and without receivers', () => {
    const plain = [{ from: 'engineer', to: 'engineering', mode: 'prop' }];
    expect(run('a.engineer + b?.engineer + engineer + c.engineerX', plain).text).toBe(
      'a.engineering + b?.engineering + engineer + c.engineerX',
    );
    const rec = [{ from: 'engineer', to: 'engineering', mode: 'prop', receivers: '(modules|cfg\\.modules)' }];
    expect(run('modules.engineer cfg.modules?.engineer other.engineer', rec).text).toBe(
      'modules.engineering cfg.modules?.engineering other.engineer',
    );
  });

  it('attr rewrites value and data attributes only', () => {
    const r = run('<option value="weapons"> <b data-station="weapons"> <i class="weapons"> <i title="weapons">', [
      { from: 'weapons', to: 'gunnery', mode: 'attr' },
    ]);
    expect(r.text).toBe('<option value="gunnery"> <b data-station="gunnery"> <i class="weapons"> <i title="weapons">');
  });

  it('guardedKey only on station-keyed or module lines', () => {
    const e = [{ from: 'weapons', to: 'gunnery', mode: 'guardedKey' }];
    expect(run('{ helm: 1, weapons: 2, engineer: 3 }', e).text).toBe('{ helm: 1, gunnery: 2, engineer: 3 }');
    expect(run('{ weapons: 2, heavy_torpedoes: true }', e).text).toBe('{ gunnery: 2, heavy_torpedoes: true }');
    expect(run('{ weapons: 2, other: 1 }', e).text).toBe('{ weapons: 2, other: 1 }');
  });

  it('literal replaces plain substrings', () => {
    const r = run('a.b(x) a.b(y) axb', [{ from: 'a.b(', to: 'c.d(', mode: 'literal' }]);
    expect(r.text).toBe('c.d(x) c.d(y) axb');
    expect(r.counts['a.b(']).toBe(2);
  });
});

describe('rename-tokens behaviour', () => {
  it('deny-list skips whole lines for the given file only', () => {
    const map = {
      entries: [{ from: 'Foo', to: 'Bar', mode: 'ident' }],
      deny: [{ file: 'src/a.js', lineIncludes: 'keep' }],
    };
    const text = 'Foo\nFoo keep\nFoo';
    expect(applyMapToText(text, 'src/a.js', map).text).toBe('Bar\nFoo keep\nBar');
    expect(applyMapToText(text, 'src/b.js', map).text).toBe('Bar\nBar keep\nBar');
  });

  it('applies longest from first', () => {
    const r = run('FooBar Foo', [
      { from: 'Foo', to: 'X', mode: 'ident' },
      { from: 'FooBar', to: 'Y', mode: 'ident' },
    ]);
    expect(r.text).toBe('Y X');
    const lit = run('abcd ab', [
      { from: 'ab', to: 'Q', mode: 'literal' },
      { from: 'abcd', to: 'Z', mode: 'literal' },
    ]);
    expect(lit.text).toBe('Z Q');
  });

  it('is idempotent', () => {
    const map = { entries: [{ from: 'ConduitGrid10x10', to: 'ConduitGrid', mode: 'ident' }], deny: [] };
    const once = applyMapToText('import { ConduitGrid10x10 } from "x";', 'src/a.js', map);
    const twice = applyMapToText(once.text, 'src/a.js', map);
    expect(twice.text).toBe(once.text);
    expect(Object.keys(twice.counts)).toHaveLength(0);
  });

  it('preserves CRLF and LF', () => {
    const e = [{ from: 'Foo', to: 'Bar', mode: 'ident' }];
    expect(run('Foo\r\nFoo\r\n', e).text).toBe('Bar\r\nBar\r\n');
    expect(run('Foo\nFoo\n', e).text).toBe('Bar\nBar\n');
    expect(run('Foo\r\nFoo\nFoo', e).text).toBe('Bar\r\nBar\nBar');
  });

  it('limits entries by files prefix', () => {
    const e = [{ from: 'Foo', to: 'Bar', mode: 'ident', files: ['public/'] }];
    expect(run('Foo', e, {}, 'src/a.js').text).toBe('Foo');
    expect(run('Foo', e, {}, 'public/js/a.js').text).toBe('Bar');
  });

  it('reports per-entry counts aligned with the map', () => {
    const r = run('A B A', [
      { from: 'A', to: 'a', mode: 'ident' },
      { from: 'B', to: 'b', mode: 'ident' },
      { from: 'C', to: 'c', mode: 'ident' },
    ]);
    expect(r.entryCounts).toEqual([2, 1, 0]);
  });
});

describe('listTargetFiles', () => {
  it('filters to the code set and honours exclusions', () => {
    const files = listTargetFiles({ docs: false });
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.startsWith('public/vendor/'))).toBe(false);
    expect(files.some((f) => /-model-data\.js$/.test(f))).toBe(false);
    expect(files.some((f) => f.startsWith('scripts/codemods/'))).toBe(false);
    expect(files.includes('AGENTS.md')).toBe(false);
    expect(listTargetFiles({ docs: true }).includes('AGENTS.md')).toBe(true);
  });
});

describe('split-imports', () => {
  const targets = [
    { base: 'turret-math.js', exports: new Set(['DEG', 'clampToArc', 'bodyToWorld']) },
    { base: 'yamato-spec.js', exports: new Set(['DREADNOUGHT_TURRETS', 'DREADNOUGHT_MAIN_GUN']) },
  ];
  const opts = { fromBase: 'dreadnought-spec.js', targets };

  it('splits a single-line import keeping prefix and quotes', () => {
    const r = splitImportsInText(`import { DEG, DREADNOUGHT_TURRETS } from "../../public/js/dreadnought-spec.js";\n`, opts);
    expect(r.errors).toEqual([]);
    expect(r.text).toBe(
      `import { DEG } from "../../public/js/turret-math.js";\nimport { DREADNOUGHT_TURRETS } from "../../public/js/yamato-spec.js";\n`,
    );
  });

  it('handles multi-line, aliases and trailing commas', () => {
    const src = `import {\n  clampToArc as clamp,\n  DREADNOUGHT_MAIN_GUN,\n  bodyToWorld,\n} from './dreadnought-spec.js'\nconst x = 1;`;
    const r = splitImportsInText(src, opts);
    expect(r.errors).toEqual([]);
    expect(r.text).toBe(
      `import { clampToArc as clamp, bodyToWorld } from './turret-math.js'\nimport { DREADNOUGHT_MAIN_GUN } from './yamato-spec.js'\nconst x = 1;`,
    );
  });

  it('emits only the target that is needed and handles re-exports', () => {
    const r = splitImportsInText(`export { DEG } from './dreadnought-spec.js';`, opts);
    expect(r.text).toBe(`export { DEG } from './turret-math.js';`);
  });

  it('keeps CRLF when splitting', () => {
    const r = splitImportsInText(`import { DEG, DREADNOUGHT_TURRETS } from './dreadnought-spec.js';\r\n`, opts);
    expect(r.text).toBe(`import { DEG } from './turret-math.js';\r\nimport { DREADNOUGHT_TURRETS } from './yamato-spec.js';\r\n`);
  });

  it('errors on unknown names and leaves them untouched', () => {
    const src = `import { DEG, NOPE } from './dreadnought-spec.js';`;
    const r = splitImportsInText(src, opts);
    expect(r.errors.join(' ')).toContain('NOPE');
    expect(r.text).toBe(src);
  });

  it('errors on namespace imports', () => {
    const r = splitImportsInText(`import * as D from './dreadnought-spec.js';`, opts);
    expect(r.errors.length).toBe(1);
  });

  it('ignores other modules', () => {
    const src = `import { DEG } from './other.js';`;
    const r = splitImportsInText(src, opts);
    expect(r.changed).toBe(false);
    expect(r.errors).toEqual([]);
  });

  it('parseExports reads declarations and export lists', () => {
    const s = parseExports(`export const A = 1;\nexport function b() {}\nexport class C {}\nconst d = 1, e = 2;\nexport { d, e as f };`);
    expect([...s].sort()).toEqual(['A', 'C', 'b', 'd', 'f']);
  });
});
