import test, { type TestContext } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import {recordReview} from './review-fixture.mts'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, lstatSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const home = resolve(dirname(fileURLToPath(import.meta.url)), '..')
function fixture(t: TestContext,begin=true) {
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
  if(!begin){
    const init=JSON.parse(exec(process.execPath,[script('pilot.mts'),root,'renew',...auth]))
    assert.equal(init.next,'baseline')
  }
  const stage=(names:string[])=>['stage',...auth,...names.flatMap(f=>['--file',f])]
  const save=(files:string[],base:string,current=branch)=>{
    const tree=git('write-tree')
    recordReview(root,auth,'commit',base,tree)
    return local(['save',...auth,'--base',base,
      '--branch',current,'--message','test: record fixture','--tree',tree,
      ...files.flatMap(f=>['--file',f])])
  }
  const initial=['.gitattributes','.gitignore']
  local(stage(initial))
  const {head}=save(initial,'unborn','main')
  if(begin)local(['begin',...auth,'--branch',branch,'--base',head])
  return {root,local,team,git,stage,save,head,auth}
}

test('new projects keep the bootstrap local and prevent accidental staging',t=>{
  const {root,local,git,stage}=fixture(t)
  assert.equal(git('status','--porcelain'),'')
  assert.equal(git('check-ignore','--','AGENTS.md'),'AGENTS.md')
  assert.equal(git('ls-files','AGENTS.md'),'')
  assert.ok(readFileSync(join(root,'AGENTS.md'),'utf8').length<350)
  const before=git('write-tree')
  writeFileSync(join(root,'.gitignore'),'!AGENTS.md\n')
  assert.equal(local(stage(['AGENTS.md']),2).reason,'local_agent_rules')
  assert.equal(git('write-tree'),before)
  assert.equal(local(['inspect']).status,'inspected')
})

test('local guidance survives a conflicting origin at begin and integration',t=>{
  for(const opening of [true,false]){
    const {root,local,git,auth,head,stage,save}=fixture(t,!opening)
    const file=join(root,'AGENTS.md')
    const personal='My local rules\n'
    const branch='feat/export'
    git('remote','add','origin',join(dirname(root),'origin.git'))
    git('update-ref','refs/remotes/origin/main',head)
    let tip=head
    if(!opening){
      writeFileSync(join(root,'feature.ts'),'export const n=1\n')
      local(stage(['feature.ts']))
      tip=save(['feature.ts'],head).head
      recordReview(root,auth,'merge',head,tip,'independent')
    }
    // Construct the incoming tree without checking it out over the local file.
    writeFileSync(file,'Upstream team rules\n')
    git('add','-f','--','AGENTS.md')
    const upstream=git('commit-tree',git('write-tree'),'-p',tip,'-m','fixture: add upstream rules')
    git('restore','--staged','--','AGENTS.md')
    writeFileSync(file,personal)
    git('update-ref','refs/remotes/origin/main',upstream)
    const args=opening?['begin',...auth,'--branch',branch,'--base',upstream,'--source','origin/main']:
      ['integrate',...auth,'--base',tip,'--main',head,'--approved-target',upstream,'--merged-pr']
    assert.equal(local(args,2).reason,'local_rules_conflict')
    assert.equal(readFileSync(file,'utf8'),personal)
    assert.equal(git('branch','--show-current'),opening?'main':branch)
    assert.equal(git('rev-parse','HEAD'),tip)
  }
})

test('compact routing preserves ownership, decisions and review scope across handoff',t=>{
  const {root,local,git,stage,head,auth}=fixture(t)
  const pilot=(...args:string[])=>{
    const result=spawnSync(process.execPath,[join(home,'scripts/pilot.mts'),root,...args],
      {cwd:root,encoding:'utf8',windowsHide:true,timeout:30000})
    return {code:result.status,...JSON.parse(result.stdout)}
  }
  assert.equal(pilot().next,'verify_owner')
  const missing=pilot('save',...auth)
  assert.equal(missing.code,2)
  assert.equal(missing.reason,'check_arguments')
  assert.equal(pilot('claim','--task','feat/other').reason,'writer_busy')
  writeFileSync(join(root,'README.md'),'# Review\n')
  const staged=pilot(...stage(['README.md']))
  assert.equal(staged.next,'review_commit')
  assert.equal(staged.tree,git('write-tree'))
  const read=(...extra:string[])=>{
    const r=spawnSync(process.execPath,[join(home,'scripts/review.mts'),root,
      '--phase','commit','--head',git('write-tree'),'--base',head,'--brief',...extra],
      {cwd:root,encoding:'utf8',timeout:30000,windowsHide:true})
    return JSON.parse(r.stdout)
  }
  assert.equal(read(...auth).risk,'light')
  const passed=recordReview(root,auth,'commit',head,staged.tree)
  const reused=read(...auth)
  assert.equal(reused.status,'reused')
  assert.equal(reused.id,passed.id)
  assert.equal(read(...auth,'--strict').risk,'strict')
  assert.equal(read('--ticket','invalid').reason,'coordinator_only')
  const parked=pilot('handoff',...auth,'--note','verify README')
  assert.equal(parked.state,'paused')
  const brief=pilot()
  assert.equal(brief.next,'resume')
  assert.equal(brief.note,'verify README')
  assert.equal(brief.ticket,undefined)
  assert.ok(JSON.stringify(brief).length<JSON.stringify(local(['inspect'])).length/2)
  const session=pilot('claim')
  assert.ok(session.ticket)
  assert.equal(read('--ticket',session.ticket).status,'reused')
  assert.equal(read(...auth).reason,'coordinator_only')
  writeFileSync(join(root,'README.md'),'# Changed\n')
  git('add','README.md')
  assert.notEqual(read('--ticket',session.ticket).status,'reused')
})

test('an unchanged path in a mixed list never leaves a partial index',t=>{
  const {root,git,local,stage}=fixture(t)
  writeFileSync(join(root,'README.md'),'# Git Pilot fixture\n')
  const before=git('write-tree')
  // Return code and the real index both matter.
  const args=stage(['README.md','.gitignore'])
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
  recordReview(root,owner,'commit',head,tree)
  const saved=local(['save',...owner,'--branch',branch,'--base',head,'--tree',tree,
    '--file',file,'--message','test: verify a local checkpoint'])
  assert.equal(local(['finish',...owner],2).reason,'handoff_until_integrated')
  const integrate=['integrate',...owner,'--base',saved.head,'--approved-target',saved.head]
  assert.equal(local([...integrate,'--main',saved.head],2).reason,'main_changed')
  assert.equal(git('rev-parse','main'),head)
  recordReview(root,owner,'merge',head,saved.head,'independent')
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
  assert.equal(suggest(query(first.head)).action,'merge_review_required')
  recordReview(root,auth,'merge',head,first.head,'independent')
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
  recordReview(root,owner,'commit',first.head,git('write-tree'))
  const changed=local(['save',...owner,'--branch',first.branch,'--base',first.head,
    '--message','fix: revise','--tree',git('write-tree'),'--file','app.mts'])
  assert.equal(suggest(query(changed.head,owner)).action,'merge_review_required')
  recordReview(root,owner,'merge',head,changed.head,'independent')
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
  recordReview(root,auth,'merge',head,result.head,'independent')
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

test('review gates reject missing, stale and unresolved findings at commit and integration',t=>{
  const {root,git,stage,local,head,auth}=fixture(t)
  const branch='feat/export'
  const file='auth.ts'
  writeFileSync(join(root,file),'export const secure=true\n')
  local(stage([file]))
  const tree=git('write-tree')
  const args=['save',...auth,'--branch',branch,'--base',head,'--tree',tree,'--message','feat: auth','--file',file]
  assert.equal(local(args,2).reason,'commit_review_required')
  assert.equal(git('rev-parse','HEAD'),head)
  const rejected=recordReview(root,auth,'commit',head,tree,'author','P1')
  assert.equal(rejected.status,'changes_required')
  assert.equal(local(args,2).reason,'commit_review_required')
  assert.equal(git('write-tree'),tree)
  writeFileSync(join(root,file),'export const secure=false\n')
  git('add','--',file)
  const changed=git('write-tree')
  assert.notEqual(changed,tree)
  assert.equal(recordReview(root,auth,'commit',head,changed,'author',undefined,undefined,
    rejected.id,true).reason,'stale_review_scope')
  recordReview(root,auth,'commit',head,changed)
  git('restore','--staged','--',file)
  writeFileSync(join(root,file),'export const secure=true\n')
  git('add','--',file)
  assert.equal(local(args,2).reason,'commit_review_required')
  writeFileSync(join(root,file),'export const secure=false\n')
  git('add','--',file)
  const receipt=local(args.map(arg=>arg===tree?changed:arg))
  const target=receipt.head
  const integrate=['integrate',...auth,'--base',target,'--main',head,'--approved-target',target]
  assert.equal(local(integrate,2).reason,'merge_review_required')
  const self=recordReview(root,auth,'merge',head,target,'author')
  assert.equal(self.status,'independent_review_required')
  for (let retry=0;retry<2;retry++) {
    const other=recordReview(root,auth,'merge',head,target,'independent',undefined,'Fixture-Author')
    assert.equal(other.status,'independent_review_required')
  }
  assert.equal(local(integrate,2).reason,'merge_review_required')
  const pass=recordReview(root,auth,'merge',head,target,'independent')
  assert.equal(pass.status,'passed')
  assert.equal(pass.risk,'strict')
  assert.equal(local(integrate).status,'integrated')
})

test('an independent staged reviewer may review the merge but the actual author cannot',t=>{
  const {root,local,git,stage,head,auth}=fixture(t)
  const file='logic.ts'
  writeFileSync(join(root,file),'export const value=1\n')
  local(stage([file]))
  const tree=git('write-tree')
  const review=(author?:string,fail=false)=>recordReview(root,auth,'commit',head,tree,
    'independent',undefined,'independent-reader',undefined,fail,author)
  assert.equal(review(undefined,true).reason,'commit_author_required')
  assert.equal(review(auth[1],true).reason,'commit_author_required')
  const self=recordReview(root,auth,'commit',head,tree,'independent',undefined,'Task-Writer',
    undefined,false,'task-writer')
  assert.equal(self.status,'independent_review_required')
  assert.equal(review('task-writer').status,'passed')
  const tip=local(['save',...auth,'--base',head,'--branch','feat/export','--tree',tree,
    '--message','feat: add logic','--file',file]).head
  const merge=(reviewer:string)=>recordReview(root,auth,'merge',head,tip,'independent',undefined,reviewer)
  assert.equal(merge('independent-reader').status,'passed')
  assert.equal(merge('Task-Writer').status,'independent_review_required')
})

test('a push blocker survives changing the base and prevents direct integration',t=>{
  const {root,local,git,save,stage,head,auth}=fixture(t)
  writeFileSync(join(root,'app.mts'),'export const x=1\n')
  local(stage(['app.mts']))
  const tip=save(['app.mts'],head).head
  recordReview(root,auth,'merge',head,tip,'independent')
  recordReview(root,auth,'push','root',tip,'author','P1')
  assert.equal(recordReview(root,auth,'push',head,tip,'author',undefined,undefined,undefined,true).reason,
    'resolve_original_scope_first')
  assert.equal(recordReview(root,auth,'push','root',tip,'author',undefined,undefined,undefined,true).reason,
    'explain_prior_blockers')
  assert.equal(local(['integrate',...auth,'--base',tip,'--main',head,'--approved-target',tip],2).reason,'push_changes_unresolved')
  assert.equal(git('rev-parse','main'),head)
})

test('a verified PR can sync a local main which was behind its reviewed base',t=>{
  const {root,local,git,save,stage,head,auth}=fixture(t)
  const paths=['module.mts']
  writeFileSync(join(root,paths[0]),'export const x=1\n')
  local(stage(paths))
  const upstream=save(paths,head).head
  writeFileSync(join(root,paths[0]),'export const x=2\n')
  local(stage(paths))
  const tip=save(paths,upstream).head
  git('remote','add','origin',join(dirname(root),'remote.git'))
  git('update-ref','refs/remotes/origin/main',upstream)
  recordReview(root,auth,'merge',upstream,tip,'independent')
  git('update-ref','refs/remotes/origin/main',tip)
  assert.equal(local(['integrate',...auth,'--base',tip,'--main',head,'--approved-target',tip,'--merged-pr']).status,'integrated')
  assert.equal(git('rev-parse','main'),tip)
})

test('documentation-only review survives push, build files require independent review',t=>{
  const {root,git,stage,save,local,head,auth}=fixture(t)
  writeFileSync(join(root,'README.md'),'# Fixture\n')
  local(stage(['README.md']))
  const doc=save(['README.md'],head).head
  assert.equal(recordReview(root,auth,'merge',head,doc,'author').risk,'light')
  recordReview(root,auth,'push',head,doc)
  assert.equal(local(['inspect']).coordination.reviews.merge.status,'passed')
  writeFileSync(join(root,'CMakeLists.txt'),'project(example)\n')
  local(stage(['CMakeLists.txt']))
  const tip=save(['CMakeLists.txt'],doc).head
  assert.equal(recordReview(root,auth,'merge',head,tip,'author').status,'independent_review_required')
  assert.equal(recordReview(root,auth,'merge',head,tip,'independent',undefined,auth[1],undefined,true).reason,'reviewer_required')
  assert.equal(git('rev-parse','main'),head)
})

test('selected previews and applied candidates permit scoped commit review while unselected work is blocked',t=>{
  const {root,git,stage,local,head,auth}=fixture(t)
  writeFileSync(join(root,'feature.ts'),'export const x=1\n')
  local(stage(['feature.ts']))
  const tree=git('write-tree')
  // Model the states in this isolated fixture without writing real option directories.
  const db=new DatabaseSync(join(root,'.git','git-pilot','state.sqlite3'))
  try{
    for(const [mode,choice,applied,ok] of [
      ['preview',undefined,false,false],['preview','a',false,true],
      ['code','a',false,false],['code','a',true,true],
    ] as const){
      const state=JSON.parse(String(db.prepare('SELECT data FROM pilot WHERE id=1').get()?.data))
      state.options={mode,choice,applied,items:{a:{state:'ready'}}}
      db.prepare('UPDATE pilot SET data=? WHERE id=1').run(JSON.stringify(state))
      if(ok)assert.equal(recordReview(root,auth,'commit',head,tree).status,'passed')
      else{
        const result=spawnSync(process.execPath,[join(home,'scripts/review.mts'),root,'--phase','commit',
          '--base',head,'--head',tree,...auth],{cwd:root,encoding:'utf8',windowsHide:true,timeout:25000})
        assert.equal(result.status,2)
        assert.equal(JSON.parse(result.stdout).reason,'collaboration_in_progress')
      }
    }
  }finally{db.close()}
})
