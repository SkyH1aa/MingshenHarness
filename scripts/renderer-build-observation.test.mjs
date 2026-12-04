import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const moduleUrl = new URL('./renderer-build-observation.mjs', import.meta.url).href;

async function scenario(action, reject = false) {
  const temporary = await mkdtemp(join(tmpdir(), 'mingshen-renderer-observation-'));
  try {
    const source = `
      import assert from 'node:assert/strict';
      import { mkdir, writeFile, unlink } from 'node:fs/promises';
      import { resolve } from 'node:path';
      import { pathToFileURL } from 'node:url';
      const root=resolve('apps/desktop/out/renderer');
      await mkdir(resolve(root,'assets'),{recursive:true});
      for(const [file,content] of Object.entries({
        'index.html':'<script type=module src=assets/index-a.js></script><link rel=stylesheet href=assets/index-a.css>',
        'assets/index-a.js':'/* frozen entry */',
        'assets/index-a.css':'body { color: black; }',
        'assets/dashboard-lazy.css':'.dashboard { display: grid; }',
        'assets/unused-lazy.js':'/* still covered by the frozen inventory */'
      }))await writeFile(resolve(root,file),content);
      const url=file=>pathToFileURL(resolve(root,file)).href;
      const document={rendererUrl:url('index.html'),modules:[url('assets/index-a.js')],styles:[url('assets/index-a.css')]};
      const client={evaluate:async()=>structuredClone(document)};
      let verified=0;
      const ownership={isVerified:()=>true,verify:async()=>{verified++}};
      const {captureRendererBuild,verifyRendererBuild}=await import(${JSON.stringify(moduleUrl)});
      const before=await captureRendererBuild(client,ownership);
      assert.equal(before.files.length,5);
      const act=async()=>{${action}};
      ${reject ? "await assert.rejects(act);" : 'await act();'}
      assert.ok(verified>=2,'Every observation must verify ownership');
    `;
    const result = await runFile(process.execPath, ['--input-type=module', '-e', source], { cwd: temporary, maxBuffer: 1024 * 1024 });
    assert.equal(result.stderr, '');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

test('unchanged entries and inventory pass', () => scenario(`
  const after=await verifyRendererBuild(client,before,ownership);
  assert.equal(after.unchanged,true);assert.deepEqual(after.files,before.files);
`));

test('existing lazy CSS can mount and unmount while entry CSS stays fixed', () => scenario(`
  document.styles.push(url('assets/dashboard-lazy.css'));
  const after=await verifyRendererBuild(client,before,ownership);
  assert.equal(after.styles.length,2);assert.equal(after.entryStyles.length,1);
  document.styles.pop();
  const next=await verifyRendererBuild(client,after,ownership);
  assert.equal(next.unchanged,true);assert.equal(next.entryStyles.length,1);
`));

for (const [name, action] of [
  ['new disk asset', "await writeFile(resolve(root,'assets/new.css'),'body{}');"],
  ['changed unmounted lazy chunk', "await writeFile(resolve(root,'assets/unused-lazy.js'),'/* replaced */');"],
  ['changed lazy stylesheet', "await writeFile(resolve(root,'assets/dashboard-lazy.css'),'.replaced{}');document.styles.push(url('assets/dashboard-lazy.css'));"],
  ['missing unmounted file', "await unlink(resolve(root,'assets/unused-lazy.js'));"],
  ['changed index', "await writeFile(resolve(root,'index.html'),'<p>replaced index</p>');"],
  ['changed module entry', "document.modules=[url('assets/unused-lazy.js')];"],
  ['extra module entry', "document.modules.push(url('assets/unused-lazy.js'));"],
  ['missing module entry', 'document.modules=[];'],
  ['missing initial stylesheet', "document.styles=[url('assets/dashboard-lazy.css')];"],
  ['no stylesheet', 'document.styles=[];'],
  ['duplicated stylesheet', 'document.styles.push(document.styles[0]);'],
  ['remote stylesheet', "document.styles.push('https://example.invalid/injected.css');"],
  ['out-of-tree stylesheet', "document.styles.push(url('../outside.css'));"],
  ['unknown stylesheet', "document.styles.push(url('assets/unknown.css'));"],
  ['different renderer entry', "document.rendererUrl=url('other.html');"],
  ['renderer URL changed query', "document.rendererUrl+='?other-document';"],
]) {
  test(`${name} is rejected`, () => scenario(`${action}await verifyRendererBuild(client,before,ownership);`, true));
}

test('unverified renderer ownership is rejected', () => scenario(`
  await assert.rejects(()=>captureRendererBuild(client,{isVerified:()=>false,verify:async()=>{throw Error('must not run')}}));
  await verifyRendererBuild(client,before,ownership);
`));
