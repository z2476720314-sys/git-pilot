import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { type TestContext } from 'node:test'

const entry = fileURLToPath(new URL('../scripts/preflight.mts', import.meta.url))
type Finding = {path: string, rule: string, line?: number, target?: string}

function fixture(t: TestContext) {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'pilot-audit-'))
  t.after(() => {
    assert.equal(realpathSync(dir), dir)
    assert.equal(dirname(dir), parent)
    assert.ok(basename(dir).startsWith('pilot-audit-') && !lstatSync(dir).isSymbolicLink())
    rmSync(dir, {recursive: true})
  })
  const env = {...process.env, GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
    GIT_CONFIG_GLOBAL: process.platform==='win32' ? 'NUL' : '/dev/null'}
  const git = (...args:string[]) => execFileSync('git',args,{cwd:dir,env,encoding:'utf8',windowsHide:true}).trim()
  git('init','-q','--initial-branch=main','--template=')
  git('config','core.autocrlf','false')
  git('config','core.eol','lf')
  git('config','user.name','pilot-test')
  git('config','user.email','pilot-test@example.org')
  const history = (files:Record<string,string|null>, message:string) => {
    for (const [path,content] of Object.entries(files)) {
      const target=join(dir,path)
      mkdirSync(dirname(target),{recursive:true})
      if (content===null) unlinkSync(target)
      else writeFileSync(target,content)
    }
    git('add','--',...Object.keys(files))
    git('commit','-qm',message)
    return git('rev-parse','HEAD')
  }
  const base = (files:Record<string,string>) => history({
    'AGENTS.md':'<!-- git-pilot:v1 -->\n','.gitignore':'dist/\n','.gitattributes':'* text=auto\n',
    'README.md':'# Demo\n',...files,
  },'chore: fixture')
  function run(from?:string, deep=false) {
    const head=git('rev-parse','HEAD')
    const before=git('write-tree')
    const output=spawnSync(process.execPath,[entry,dir,'--branch','main','--head',head,
      ...(from?['--base',from]:[]),...(deep?['--refactor']:[])],
      {cwd:dir,env,encoding:'utf8',timeout:20000,windowsHide:true})
    assert.ifError(output.error)
    assert.equal(git('rev-parse','HEAD'),head)
    assert.equal(git('write-tree'),before)
    assert.equal(git('status','--porcelain'),'')
    const data=JSON.parse(output.stdout)
    assert.ok(Array.isArray(data.blocked) && Array.isArray(data.review),output.stdout)
    const findings:Finding[]=[...data.blocked,...data.review]
    return {data,code:output.status,findings,has:(rule:string,path?:string)=>
      findings.some(f=>f.rule===rule && (!path || path===f.path))}
  }
  return {base,history,run}
}

test('a rename checks unchanged callers, startup commands and docs; a repaired tip passes',t=>{
  const {base,history,run}=fixture(t)
  const old=base({
    'src/old.mts':'export const value=42\n',
    'src/app.mts':"import {value} from './old.mts'\nconsole.log(value)\n",
    'README.md':'# Demo\n[Guide](docs/old.md)\n~~~sh\nnode src/old.mts\nnpm run old\n~~~\n',
    'docs/old.md':'# Guide\n',
    'package.json':JSON.stringify({scripts:{start:'node src/old.mts',old:'node src/old.mts'}}),
    'CHANGELOG.md':'Historical link [old](docs/old.md)\n',
  })
  history({'src/old.mts':null,'src/new.mts':'export const value=42\n',
    'docs/old.md':null,'docs/current.md':'# Guide\n',
    'package.json':JSON.stringify({scripts:{start:'node src/old.mts'}})},'chore: move files')
  const result=run(old)
  assert.equal(result.code,2,JSON.stringify(result.data))
  assert.ok(result.has('removed_import','src/app.mts'))
  assert.ok(result.has('removed_command_target','package.json'))
  assert.ok(result.has('removed_command_target','README.md'))
  assert.ok(result.has('removed_script','README.md'))
  assert.ok(result.findings.some(f=>f.rule==='removed_doc_link' && f.line===2 && f.path==='README.md'))
  assert.ok(!result.findings.some(f=>f.path==='CHANGELOG.md'))
  history({'src/app.mts':"import {value} from './new.mts'\nconsole.log(value)\n",
    'README.md':'# Demo\n[Guide](docs/current.md)\n~~~sh\nnode src/app.mts\nnpm run start\n~~~\n',
    'package.json':JSON.stringify({scripts:{start:'node src/app.mts'}})},'docs: fix all consumers')
  const clean=run(old)
  assert.equal(clean.code,0,JSON.stringify(clean.data))
})

test('lost references, dependency, sample config, API and duplicate candidates are review only',t=>{
  const {base,history,run}=fixture(t)
  const old=base({
    'package.json':JSON.stringify({dependencies:{'@demo/old':'1','keep':'1'}}),
    'src/lib.ts':'export const n=1\n',
    'src/app.ts':"import './lib.js'\nimport '@demo/old/cli'\nimport 'keep'\nconsole.log(process.env.OLD_KEY)\nrouter.get('/old', read)\n",
    'README.md':'# Demo\nGET /old\n',
    '.env.example':'OLD_KEY=not-a-real-value\n',
    'src/entry.ts':'export const start = 1\n',
  })
  history({'src/app.ts':"import 'keep'\nrouter.get('/new', read)\n",
    'src/lib-copy.ts':'export const n=1\n'},'refactor: replace handler')
  const r=run(old)
  assert.equal(r.code,3,JSON.stringify(r.data))
  for (const rule of ['lost_importers','dependency_no_longer_used','stale_config_key','stale_api_example','duplicate_source']) {
    assert.ok(r.has(rule),JSON.stringify(r.findings))
  }
  assert.ok(!r.findings.some(f=>f.path==='src/entry.ts'||f.target==='keep'))
  assert.ok(!JSON.stringify(r.data).includes('not-a-real-value'))
})

test('resolver handles percent-encoded links, code fences, dynamic imports and TS extension mapping',t=>{
  const {base,history,run}=fixture(t)
  const old=base({'lib.mts':'export const a = 1\n','docs/用 法.md':'# About\n',
    'index.mts':"import './lib.mjs'\n"})
  history({'README.md':'# Demo\n[Guide](docs/用%20法.md#about)\n[web](https://example.org)\n~~~\n[dummy](gone.md)\n~~~\n',
    'index.mts':"void import('./lib.mjs')\n"},'refactor: dynamic loading')
  const r=run(old,true)
  assert.equal(r.code,0,JSON.stringify(r.data))
  assert.equal(r.data.refactor.mode,'full')
})

test('explicit review covers old scripts and legacy copies without deleting them',t=>{
  const {base,run}=fixture(t)
  base({'README.md':'# Demo\n~~~sh\nnpm run gone\n~~~\n','package.json':'{"scripts":{}}',
    'src/tool.legacy.ts':'export const v=2\n','docs/help.md':'[guide](missing.md)\n'})
  const r=run(undefined,true)
  assert.equal(r.code,3,JSON.stringify(r.data))
  assert.ok(r.has('missing_script') && r.has('suspect_legacy_file') && r.has('missing_doc_link'))
})

test('a deleted historical secret still blocks even when the current tree is repaired',t=>{
  const {base,history,run}=fixture(t)
  const old=base({})
  history({'.env':'SYNTHETIC=never-return-this-value\n'},'test: temporary fixture')
  history({'.env':null,'README.md':'# Fixed\n'},'refactor: remove file')
  const r=run(old)
  assert.equal(r.code,2)
  assert.ok(r.has('private_path','.env'))
  assert.ok(!JSON.stringify(r.data).includes('never-return-this-value'))
})

test('removing an installed dependency and leaving an import or unchanged lock is reported',t=>{
  const {base,history,run}=fixture(t)
  const old=base({'package.json':'{"dependencies":{"left":"1"}}','package-lock.json':'{}',
    'src/main.js':"import a from 'left'\n"})
  history({'package.json':'{"dependencies":{}}'},'chore: remove dependency')
  const r=run(old)
  assert.equal(r.code,3,JSON.stringify(r.data))
  assert.ok(r.has('removed_dependency_in_use') && r.has('lockfile_review'))
})

test('retired Python modules and documented CLI flags are reviewed, never automatically removed', t=>{
  const {base,history,run}=fixture(t)
  const old=base({
    'bin/main.py':'from helpers import run\nparser.add_argument("--legacy-name")\n',
    'bin/helpers.py':'def run(): pass\n',
    'README.md':'~~~sh\npython bin/main.py --legacy-name test\n~~~\n',
  })
  history({'bin/helpers.py':null,'bin/main.py':'from helpers import run\nparser.add_argument("--name")\n'},'refactor: change flag')
  const r=run(old)
  assert.equal(r.code,3,JSON.stringify(r.data))
  assert.ok(r.has('removed_python_import','bin/main.py'))
  assert.ok(r.has('retired_cli_option','README.md'))
})

test('multiline imports count, historical examples do not block a clean refactor',t=>{
  const {base,history,run}=fixture(t)
  const old=base({
    'src/module.ts':'export const ok=1\n',
    'src/index.ts':"import {\n  ok,\n} from './module.js'\n",
    'CHANGELOG.md':'# 1.0\nnode src/module.ts\n',
  })
  history({'src/module.ts':null},'refactor: merge modules')
  const broken=run(old)
  assert.ok(broken.has('removed_import','src/index.ts'))
  history({'src/index.ts':"export const ok=1\n"},'fix: inline export')
  assert.equal(run(old).code,0)
})

test('full review finds unlinked files and obsolete entry points, without leaking config contents',t=>{
  const {base,history,run}=fixture(t)
  const old=base({'package.json':'{"bin":"bin/tool.js"}','bin/tool.js':'console.log("hello")\n'})
  history({'bin/tool.js':null,'src/unlinked.ts':'export function orphan(){return 1}\n',
    'src/compat.ts':'/** @deprecated compatibility facade */\nexport const api=1\n',
    'docs/examples.md':'~~~sh\nnode bin/tool.js\n~~~\n'},'feat!: change the public API')
  const r=run(old)
  assert.equal(r.data.refactor.mode,'full')
  assert.ok(r.has('removed_package_entry'))
  assert.ok(r.has('unreferenced_candidate','src/unlinked.ts'))
  assert.ok(r.has('deprecated_marker','src/compat.ts'))
})

test('files beyond the scan limit get an explicit review signal',t=>{
  const {base,run}=fixture(t)
  base({'src/large.ts':'// '+'a'.repeat(1024*1024)})
  const result=run(undefined,true)
  assert.equal(result.code,3)
  assert.ok(result.has('refactor_manual_scan','src/large.ts'))
  assert.equal(result.data.refactor.skipped,1)
})

test('an optional dynamic import and an unresolved target ask for review, not deletion',t=>{
  const {base,history,run}=fixture(t)
  const old=base({'optional.mts':'export const x=1\n','main.mts':"void import('./optional.mts')\n"})
  history({'optional.mts':null,'extra.mts':"import './third-party.mts'\n"},
    'feat: adapt plugins\n\nBREAKING CHANGE: new entry point')
  const r=run(old)
  assert.equal(r.code,3,JSON.stringify(r.data))
  assert.equal(r.data.refactor.mode,'full')
  assert.ok(r.has('missing_relative_import','extra.mts'))
  assert.ok(r.has('removed_import','main.mts'))
})

test('strings, comments and a deprecation-matching regex are not real module consumers',t=>{
  const {base,run}=fixture(t)
  base({
    'tests/check.mts':[
      "const fixture = \"void import('./missing.mjs')\"",
      "const sample = \"x = require('./old.ts')\"",
      "const count = 1 // import('./debug.mts')",
    ].join('\n'),
    'scripts/rules.mts':"export const pattern = /@deprecated\\b|\\bDeprecationWarning\\b/\n",
  })
  const r=run(undefined,true)
  assert.equal(r.code,0,JSON.stringify(r.data))
})

test('a still present but retired package command and outdated README need review',t=>{
  const {base,history,run}=fixture(t)
  const old=base({
    'scripts/export-v1.mjs':'console.log("v1")\n',
    'package.json':JSON.stringify({scripts:{start:'node scripts/export-v1.mjs'}}),
    'README.md':'# Export\n\nRun node scripts/export-v1.mjs\n'
  })
  history({
    'scripts/export-v2.mjs':'console.log("v2")\n',
    'package.json':JSON.stringify({scripts:{start:'node scripts/export-v2.mjs'}}),
  },'refactor: replace CLI')
  const scan=run(old,true)
  assert.equal(scan.code,3)
  assert.ok(scan.has('retired_entry_retained','scripts/export-v1.mjs'))
  assert.ok(scan.findings.some(x=>x.rule==='retired_entry_in_docs' && x.path==='README.md' && x.line===3))
  history({'package.json':JSON.stringify({scripts:{start:'node scripts/export-v2.mjs',compat:'node scripts/export-v1.mjs'}})},'chore: keep old interface')
  assert.equal(run(old,true).code,0)
  history({'scripts/export-v1.mjs':null,'package.json':JSON.stringify({scripts:{start:'node scripts/export-v2.mjs'}}),
    'README.md':'# Export\n\nRun node scripts/export-v2.mjs\n'},'refactor: retire old interface')
  assert.equal(run(old,true).code,0)
})
