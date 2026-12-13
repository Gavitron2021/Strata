import './helpers/isolate-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { nativeFixture, finishJob } from './helpers/native-fixture.mjs';

const family = 'qwen4-35b-a3b';
const stock = family + '-balanced';
const id = family + '-custom-example-2';
const args = { family, model: 'Balanced', context: 65536, customId: id, loadAfter: true };

async function fixture(t) {
  const f = nativeFixture();
  t.after(() => f.cleanup());
  const source = join(f.repo, 'My build.strata');
  writeFileSync(source, 'fixture');
  f.catalog.families.push({ family, title: 'Qwen4', sizes: [{ id: stock, model: 'Balanced' }] });
  const custom = { custom: true, display_name: 'Example', base_family: family, base_model: 'Balanced' };
  for (const model of [stock, family + '-custom-example', id]) {
    const config = 'strata-' + model + '.json';
    const fields = model === stock ? {} : { ...custom, custom_source: model === id ? source : join(f.repo, 'other.strata') };
    f.installed.models.push({ model, config, ready: true, context: 16384, ...fields });
    writeFileSync(join(f.repo, config), JSON.stringify({ ...fields, gpu: 0, args: ['--max-ctx', '16384'] }));
  }
  await f.control.refresh();
  const installs = () => f.rpcCalls.filter(c => c.name === 'strata_install' && c.arguments.model).map(c => c.arguments);
  return { ...f, source, installs };
}

test('changing context preserves the exact custom file through plan, preparation and load', async t => {
  const f = await fixture(t);
  await f.control.plan(args);
  const job = await finishJob(f.control, f.control.operation('install', args).id);
  assert.equal(job.state, 'done', job.error);
  assert.deepEqual(f.installs().map(a => [a.confirm, a.custom_label, a.gguf_dir, a.context]), [
    [false, 'Example', f.source, 65536], [true, 'Example', f.source, 65536],
  ]);
  // Control returned no run_id. Neither the official build nor a namesake should win.
  assert.deepEqual(f.control.state().instances.map(i => i.model), [id]);
});

test('a renamed GGUF retains its original source and file mapping', async t => {
  const f = await fixture(t);
  const path = join(f.repo, 'strata-' + id + '.json');
  const source = join(f.repo, 'renamed.gguf');
  writeFileSync(source, 'fixture');
  const mapping = { shard1: source };
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, custom_source: source, own_gguf_dir: f.repo, own_gguf_files: mapping }));
  await f.control.refresh(true);
  await f.control.plan(args);
  const [plan] = f.installs();
  assert.equal(plan.gguf_dir, source);
  assert.deepEqual(plan.gguf_files, mapping);
});

test('a missing custom source stops preparation before Control can download stock weights', async t => {
  const f = await fixture(t);
  await f.control.plan(args);
  unlinkSync(f.source);
  await assert.rejects(f.control.plan(args), /custom model/i);
  const job = await finishJob(f.control, f.control.operation('install', args).id);
  assert.equal(job.state, 'error');
  assert.match(job.error, /custom model/i);
  assert.equal(f.installs().length, 1);
});

test('official builds keep their normal plan even when custom builds share the tier', async t => {
  const f = await fixture(t);
  await f.control.plan({ family, model: 'Balanced', context: 65536 });
  const [plan] = f.installs();
  assert.equal(plan.model, 'Balanced');
  assert.equal(plan.custom_label, undefined);
  assert.equal(plan.gguf_dir, undefined);
  await assert.rejects(f.control.plan({ ...args, customId: stock }), /custom model/i);
});
