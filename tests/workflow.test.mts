import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, lstatSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const home = resolve(dirname(fileURLToPath(import.meta.url)), '..')
function fixture(t: TestContext) {
  const parent = realpathSync(tmpdir())
  const temp = mkdtempSync(join(parent, 'pilot-regression-'))
  t.after(() => {
    assert.equal(realpathSync(temp),temp)
    assert.equal(dirname(temp),parent)
    assert.ok(basename(temp).startsWith('pilot-regression-') && !lstatSync(temp).isSymbolicLink())
    rmSync(temp,{recursive:true})
  })
  const root = join(temp,'sample')
  const env = {...process.env, GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',PYTHONUTF8:'1'}
  function exec(exe:string,args:string[],expect=0){
    const r=spawnSync(exe,args,{env, encoding:'utf8',timeout:30000,windowsHide:true,cwd:temp})
    assert.equal(r.status,expect, 'unexpected exit for '+basename(exe)+': '+r.status)
    return r.stdout.trim()
  }
  const py=process.platform==='win32'?'py':'python3'
  const pyArgs=process.platform==='win32'?['-3','-B']:['-B']
  const script=(s:string)=>join(home,'scripts',s)
  const git=(...args:string[])=>exec('git',['-C',root,...args])
  const local=(args:string[],exit=0)=>JSON.parse(exec(py,[...pyArgs,script('local_git.py'),root,...args],exit))
  const team=(args:string[],exit=0)=>JSON.parse(exec(process.execPath,[script('team.mts'),root,...args],exit))
  assert.equal(JSON.parse(exec(py,[...pyArgs,script('init_project.py'),root,'--apply'])).status,'created')
  git('config','user.name','pilot-test')
  git('config','user.email','pilot-test@example.org')
  const branch='feat/export'
  const auth=['--ticket',local(['claim','--task',branch]).ticket]
  const stage=(names:string[])=>['stage',...auth,...names.flatMap(f=>['--file',f])]
  const save=(files:string[],base:string,current=branch)=>local(['save',...auth,'--base',base,
    '--branch',current,'--message','test: record fixture','--tree',git('write-tree'),
    ...files.flatMap(f=>['--file',f])])
  const initial=['.gitattributes','.gitignore','AGENTS.md']
  local(stage(initial))
  const {head}=save(initial,'unborn','main')
  local(['begin',...auth,'--branch',branch,'--base',head])
  return {root,local,team,git,stage,save,head,auth}
}

test('an unchanged path in a mixed list never leaves a partial index',t=>{
  const {root,git,local,stage}=fixture(t)
  writeFileSync(join(root,'README.md'),'# Receipt Audit\n')
  const before=git('write-tree')
  // Return code and the real index both matter.
  const args=stage(['README.md','AGENTS.md'])
  let reply
  try {reply=local(args,2)}
  finally {assert.equal(git('write-tree'),before,'unexpected partial staging')}
  assert.equal(reply.reason,'include_unchanged_path')
  assert.equal(local(stage(['README.md'])).status,'staged')
})

test('review drift in the queue head can be isolated without losing a later submission',t=>{
  const {root,git,local,stage,save,team,head,auth}=fixture(t)
  const {round}=team(['parallel-open',...auth,'--base',head])
  for (const name of ['engine','report']){
    const file=name+'.mts'
    const {ticket}=team(['reserve','--round',round,'--agent',name,'--file',file])
    writeFileSync(join(root,file),'export const ok = true\n')
    team(['submit','--ticket',ticket,'--note','reviewed'])
  }
  team(['parallel-close',...auth])
  writeFileSync(join(root,'engine.mts'),'// edit after review\n')
  assert.equal(local(stage(['engine.mts']),2).reason,'submission_changed')
  assert.equal(local(stage(['report.mts']),2).reason,'one_submission_at_a_time')
  const info=local(['inspect']).coordination
  assert.equal(info.parallel.queue.join(','),'engine,report')
  const hold=['defer',...auth,'--agent','engine','--revision',String(info.revision),'--note','changed after review']
  assert.equal(team(['defer',...auth,'--agent','report','--revision',String(info.revision),'--note','wrong head'],2).status,'blocked')
  assert.equal(team(['defer',...auth,'--agent','engine','--revision',String(info.revision-1),'--note','stale'],2).status,'blocked')
  const reply=team(hold)
  assert.equal(reply.status,'held')
  assert.equal(reply.next,'report')
  assert.equal(team(hold,2).status,'blocked')
  local(stage(['report.mts']))
  const committed=save(['report.mts'],head)
  assert.equal(git('diff','--name-only',head,committed.head),'report.mts')
  assert.deepEqual(team(['parallel-end',...auth]).preserved,['engine'])
  assert.equal(readFileSync(join(root,'engine.mts'),'utf8'),'// edit after review\n')
  assert.equal(git('status','--porcelain'),'?? engine.mts')
  assert.equal(git('rev-list','--count','HEAD'),'2')
})
