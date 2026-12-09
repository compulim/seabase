import { Graph, type GraphController } from '../src/Graph.ts';
function make() { let c!: GraphController; const g = new Graph({ start(x) { c = x; } }); return { c, g }; }
function run(name: string, fn: () => void) { try { fn(); console.log(name, 'OK'); } catch (e) { console.log(name, 'THROWS', (e as Error).message); } }

// 1: N^2
for (const n of [1000, 4000, 16000]) {
  const { c } = make();
  c.edit(t => t.upsert('_:p', () => ({ '@id': '_:p', '@type': new Set(['X']) })));
  for (let i = 0; i < n; i++) c.edit(t => t.upsert(`_:c${i}`, () => ({ '@id': `_:c${i}`, '@type': new Set(['X']) })));
  const s = performance.now();
  c.edit(t => { for (let i = 0; i < n; i++) t.upsert('_:p', node => { node!.hasPart ??= new Set(); node!.hasPart.add(`_:c${i}`); return node!; }); });
  console.log('1: N =', n, (performance.now() - s).toFixed(1), 'ms');
}

// 2: repaired pending link then delete target
run('2', () => { const { c, g } = make(); c.edit(t => {
  try { t.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['X']), hasPart: new Set(['_:b']) })); } catch {}
  t.upsert('_:b', () => ({ '@id': '_:b', '@type': new Set(['X']) }));
  t.delete('_:b');
}); console.log('  a.hasPart', g.queryByIdentifier('_:a')?.hasPart); });

// 3: stale touched part
run('3', () => { const { c } = make();
  c.edit(t => { t.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['X']) })); t.upsert('_:b', () => ({ '@id': '_:b', '@type': new Set(['X']) })); });
  c.edit(t => {
    t.upsert('_:a', n => { n!.hasPart ??= new Set(); n!.hasPart.add('_:b'); return n!; });
    t.delete('_:b');
    t.upsert('_:a', n => { n!.identifier ??= new Set(); n!.identifier.add('_:b'); return n!; });
  }); });

// 4: toString
run('4', () => { const { c } = make();
  c.edit(t => t.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['X']), toString: ['x'] } as any)));
  c.edit(t => t.upsert('_:a', n => { delete (n as any).toString; return n!; })); });
