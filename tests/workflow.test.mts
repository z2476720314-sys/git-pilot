import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, lstatSync } from 'node:fs'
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
  writeFileSync(join(root,'README.md'),'# Git Pilot fixture\n')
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

test('self-check reads the installed Git Pilot project without claiming or changing it',()=>{
  const py=process.platform==='win32'?'py':'python3'
  function read(script:string,...args:string[]){
    const r=spawnSync(py,[...(process.platform==='win32'?['-3']:[]),'-B',join(home,'scripts',script),home,...args],{
      cwd:home,encoding:'utf8',timeout:20000,windowsHide:true,
      env:{...process.env,GIT_ALLOW_PROTOCOL:'file',GIT_OPTIONAL_LOCKS:'0',PYTHONUTF8:'1'}
    })
    return {exit:r.status,info:JSON.parse(r.stdout)}
  }
  const instructions=readFileSync(join(home,'AGENTS.md'),'utf8')
  assert.ok(instructions.startsWith('<!-- git-pilot:v1 -->'))
  assert.notEqual(instructions,readFileSync(join(home,'assets','AGENTS.md'),'utf8'))
  const before=read('init_project.py','--fact','multi-module')
  if(!existsSync(join(home,'.git'))){
    // A portable archive is never silently turned into a new repository.
    assert.equal(before.exit,2)
    assert.equal(before.info.status,'blocked')
    assert.ok(!existsSync(join(home,'.git')))
    return
  }
  assert.equal(before.exit,0)
  assert.equal(before.info.status,'managed')
  assert.deepEqual(before.info.created,[])
  const git=(...args:string[])=>execFileSync('git',['--no-optional-locks','-C',home,...args],{
    encoding:'utf8',windowsHide:true,timeout:20000
  }).trim()
  const ref=git('rev-parse','HEAD')
  const branch=git('branch','--show-current')
  const index=git('status','--porcelain=v1','--untracked-files=all')
  // Acceptance checkouts use detached HEAD. Only the primary runs inspect.
  if(branch){
    const seen=read('local_git.py','inspect')
    assert.equal(seen.exit,0)
    assert.equal(seen.info.head,ref)
    assert.equal(seen.info.branch,branch)
    assert.equal(realpathSync(seen.info.primary),realpathSync(home))
    assert.equal('ticket' in seen.info,false)
    assert.equal('holder' in seen.info.coordination,false)
  }
  assert.equal(git('rev-parse','HEAD'),ref)
  assert.equal(git('status','--porcelain=v1','--untracked-files=all'),index)
})

test('a handoff preserves edits and only an approved fast-forward completes the local task',t=>{
  const {root,local,git,stage,head,auth}=fixture(t)
  const file='fixture.mts'
  writeFileSync(join(root,file),'export const version = 1\n')
  local(stage([file]))
  const tree=git('write-tree')
  const branch=git('branch','--show-current')
  local(['handoff',...auth,'--note','review staged change'])
  const next=local(['claim'])
  assert.equal(next.branch,branch)
  assert.equal(next.head,head)
  assert.equal(next.staged,1)
  assert.equal(local(['renew',...auth],2).reason,'writer_not_owner')
  const owner=['--ticket',next.ticket]
  const saved=local(['save',...owner,'--branch',branch,'--base',head,'--tree',tree,
    '--file',file,'--message','test: verify a local checkpoint'])
  assert.equal(local(['finish',...owner],2).reason,'handoff_until_integrated')
  const integrate=['integrate',...owner,'--base',saved.head,'--approved-target',saved.head]
  assert.equal(local([...integrate,'--main',saved.head],2).reason,'main_changed')
  assert.equal(git('rev-parse','main'),head)
  assert.equal(local([...integrate,'--main',head]).status,'integrated')
  assert.equal(local(['finish',...owner]).status,'done')
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(git('rev-parse','HEAD'),saved.head)
  assert.equal(git('status','--porcelain'),'')
  assert.equal(git('remote'),'')
})

test('merge reminders follow final validation, survive handoff, and reset on a new SHA',t=>{
  const {root,local,git,save,stage,head,auth}=fixture(t)
  const suggest=(args:string[],code=0)=>{
    const r=spawnSync(process.execPath,[join(home,'scripts','merge-review.mts'),root,...args],
      {cwd:root,encoding:'utf8',windowsHide:true,timeout:25000})
    assert.equal(r.status,code,'merge review exit status')
    return JSON.parse(r.stdout)
  }
  const query=(at:string,owner=auth)=>[...owner,'--head',at,'--base',head,'--checks','passed']
  assert.equal(suggest(query(head)).action,'already_included')
  const paths=['app.mts']
  writeFileSync(join(root,'app.mts'),'export const x=1\n')
  local(stage(paths))
  const first=save(paths,head)
  assert.equal(first.nextAction,'assess_merge')
  const snapshot=git('write-tree')
  assert.equal(suggest(query(first.head).slice(0,-2)).action,'checks_pending')
  assert.equal(suggest([...query(first.head).slice(0,-1),'failed']).action,'checks_failed')
  const ask=suggest(query(first.head))
  assert.equal(ask.action,'ask_merge')
  assert.equal(ask.commits,1)
  assert.equal(ask.files,1)
  assert.equal(ask.branch,'feat/export')
  assert.equal(ask.target,'main')
  assert.equal(suggest([...query(first.head),'--authorized']).action,'already_authorized')
  assert.equal(suggest([...query(first.head),'--record','asked','--id',ask.id]).action,'recorded')
  local(['handoff',...auth,'--note','等待答复'])
  const second=local(['claim'])
  const owner=['--ticket',second.ticket]
  assert.equal(suggest(query(first.head),2).reason,'coordinator_only')
  assert.equal(suggest(query(first.head,owner)).action,'already_asked')
  assert.equal(suggest([...query(first.head,owner),'--record','deferred','--id',ask.id]).action,'recorded')
  assert.equal(suggest(query(first.head,owner)).action,'deferred')
  assert.equal(git('write-tree'),snapshot)
  assert.equal(git('rev-parse','main'),head)
  writeFileSync(join(root,'app.mts'),'export const x=2\n')
  assert.equal(suggest(query(first.head,owner)).action,'dirty')
  local(['stage',...owner,'--file','app.mts'])
  const changed=local(['save',...owner,'--branch',first.branch,'--base',first.head,
    '--message','fix: revise','--tree',git('write-tree'),'--file','app.mts'])
  assert.equal(suggest(query(changed.head,owner)).action,'ask_merge')
  assert.equal(suggest([...query(changed.head,owner),'--record','asked','--id',ask.id],2).reason,'stale_decision')
  assert.equal(suggest(query(first.head,owner),2).reason,'head_changed')
})

test('merge reminder uses the real PR stage and never treats unknown status as permission',t=>{
  const {root,local,git,save,stage,head,auth}=fixture(t)
  writeFileSync(join(root,'app.mts'),'export const x=1\n')
  local(stage(['app.mts']))
  const result=save(['app.mts'],head)
  git('remote','add','origin',join(dirname(root),'remote.git'))
  git('update-ref','refs/remotes/origin/main',head)
  const plan=(more:string[],code=0)=>{
    const r=spawnSync(process.execPath,[join(home,'scripts','merge-review.mts'),root,
      ...auth,'--base',head,'--head',result.head,'--checks','passed',...more],
      {cwd:root,encoding:'utf8',windowsHide:true,timeout:25000})
    assert.equal(r.status,code)
    return JSON.parse(r.stdout)
  }
  assert.equal(plan([]).action,'verify_remote')
  assert.equal(plan(['--remote-state','unpublished']).action,'ask_push_pr_merge')
  assert.equal(plan(['--remote-state','pushed','--remote-head',result.head]).action,'ask_pr_merge')
  const pr=['--pr','42','--remote-head',result.head]
  for (const state of ['draft','pending','blocked','closed','merged']){
    assert.equal(plan(['--remote-state',state,...pr]).action,'pr_'+state)
  }
  assert.equal(plan(['--remote-state','ready',...pr]).action,'ask_pr_merge_only')
  assert.equal(plan(['--remote-state','ready','--pr','42','--remote-head',head]).action,'verify_remote')
  git('update-ref','refs/remotes/origin/main',result.head)
  assert.equal(plan(['--remote-state','ready',...pr],2).reason,'base_changed')
  assert.equal(git('rev-parse','main'),head)
})
