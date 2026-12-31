import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync, readFileSync, existsSync, mkdtempSync, rmSync, realpathSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {recordReview} from './review-fixture.mts'

const tools=fileURLToPath(new URL('../scripts/',import.meta.url))
function fixture(t:TestContext, initialNote=false){
  const parent=realpathSync(tmpdir())
  const temp=mkdtempSync(join(parent,'pilot-versions-'))
  t.after(()=>{
    assert.equal(realpathSync(temp),temp)
    assert.equal(dirname(temp),parent)
    assert.ok(basename(temp).startsWith('pilot-versions-') && !lstatSync(temp).isSymbolicLink())
    rmSync(temp,{recursive:true})
  })
  const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',PYTHONUTF8:'1'}
  function exec(exe:string,args:string[],expected=0){
    const res=spawnSync(exe,args,{cwd:temp,env,encoding:'utf8',timeout:45000,windowsHide:true})
    assert.ifError(res.error)
    assert.equal(res.status,expected,exe+' unexpected exit '+res.status+' '+res.stdout.match(/"reason":"[^"]+"/)?.[0])
    return res.stdout.trim()
  }
  const local=(name:string,args:string[])=>JSON.parse(exec(process.platform==='win32'?'py':'python3',
    [...(process.platform==='win32'?['-3']:[]),'-B',join(tools,name+'.py'),...args]))
  const p=join(temp,'repo'), upstream=join(temp,'sandbox.git')
  const git=(...a:string[])=>exec('git',['-C',p,...a])
  const remote=(...a:string[])=>exec('git',['-C',upstream,...a])
  const history=(args:string[],exit=0)=>JSON.parse(exec(process.execPath,[join(tools,'versions.mts'),p,...args],exit))
  const pre=(args:string[],exit=0)=>JSON.parse(exec(process.execPath,[join(tools,'preflight.mts'),p,
    '--head',git('rev-parse','HEAD'),'--branch','main',...args],exit))
  local('init_project',[p,'--apply'])
  git('config','user.name','pilot-test')
  git('config','user.email','pilot-test@example.org')
  git('config','core.autocrlf','false')
  git('config','core.eol','lf')
  const auth=['--ticket',local('local_git',[p,'claim','--task','feat/demo']).ticket]
  const write=(name:string,text:string)=>writeFileSync(join(p,name),text)
  const read=(name:string)=>readFileSync(join(p,name),'utf8')
  function save(names:string[],message:string){
    const info=local('local_git',[p,'inspect'])
    const files=names.flatMap(f=>['--file',f])
    local('local_git',[p,'stage',...auth,...files])
    recordReview(p,auth,'commit',info.head,git('write-tree'))
    return local('local_git',[p,'save',...auth,'--base',info.head,'--branch',info.branch,
      '--tree',git('write-tree'),'--message',message,...files]).head as string
  }
  write('README.md','# Demo\n')
  if(initialNote){
    const note=['note','--head','unborn','--kind','added','--text','首次可用版本']
    const draft=history(note)
    assert.equal(history([...note,'--apply','--plan',draft.plan,...auth]).status,'updated')
  }
  const initial=save(['AGENTS.md','.gitignore','.gitattributes','README.md',...(initialNote?['CHANGELOG.md']:[])],'chore: baseline')
  const plan=(args:string[])=>history([...args,'--head',git('rev-parse','HEAD')])
  function apply(args:string[]){
    const info=plan(args)
    assert.equal(info.status,'planned')
    return history([...args,'--head',info.head,'--apply','--plan',info.plan,...auth])
  }
  function bare(){
    exec('git',['init','-q','--bare','--template=','--initial-branch=main',upstream])
    git('remote','add','origin',upstream)
  }
  return {p,git,remote,history,pre,auth,write,read,save,initial,plan,apply,bare}
}

test('first push keeps all reachable commits but missing branch names and tags stay visible',t=>{
  const {git,remote,history,pre,write,read,save,initial,apply,bare}=fixture(t)
  const changes:string[]=[]
  for (const [version,text] of [['1.0.0','支持下单'],['1.1.0','新增筛选'],['1.1.1','修复分页']]){
    write('app.ts','export const version="'+version+'"\n')
    const note=['note','--kind',version==='1.1.1'?'fixed':'added','--text',text]
    apply(note)
    assert.equal(history([...note,'--head',git('rev-parse','HEAD')]).status,'unchanged')
    apply(['prepare','--version',version,'--date','2026-12-30','--approved'])
    const head=save(['CHANGELOG.md','app.ts'],'feat: '+text)
    changes.push(head)
    assert.equal(apply(['tag','--tag','v'+version,'--approved']).commit,head)
    assert.equal(git('cat-file','-t','refs/tags/v'+version),'tag')
  }
  const log=read('CHANGELOG.md')
  assert.ok(log.indexOf('1.1.1')<log.indexOf('1.0.0') && log.includes('支持下单'))
  const head=git('rev-parse','HEAD')
  git('branch','archive/baseline',initial)
  git('switch','-q','-c','feat/local-only')
  write('private-draft.txt','unfinished')
  git('add','--','private-draft.txt')
  git('commit','-qm','feat: draft')
  git('switch','-q','main')
  bare()
  const before=pre(['--remote','origin','--keep','archive/baseline'],3).history
  assert.equal(before.totalCommits,4)
  assert.equal(before.pending,4)
  assert.equal(before.target,'new')
  assert.equal(before.branches.find((b:any)=>b.name==='feat/local-only').contained,false)
  assert.equal(before.branches.find((b:any)=>b.name==='archive/baseline').preserve,true)
  assert.deepEqual(before.tags.map((v:any)=>v.commit).sort(),[...changes].sort())
  assert.ok(before.tags.every((v:any)=>v.logged && v.remote==='missing'))
  assert.equal(remote('for-each-ref'),'')
  git('-c','push.followTags=false','push','-q','origin',head+':refs/heads/main')
  assert.equal(remote('rev-list','--count','main'),'4')
  assert.equal(remote('tag','--list'),'')
  assert.equal(remote('for-each-ref','--format=%(refname)','refs/heads'),'refs/heads/main')
  assert.equal(remote('show','main:CHANGELOG.md'),log.trim())
  const onlyMain=history(['audit','--head',head,'--remote','origin'],3)
  assert.equal(onlyMain.pending,0)
  assert.equal(onlyMain.tags.filter((v:any)=>v.remote==='missing').length,3)
  const tagOnly=pre(['--remote','origin','--base',head],3)
  assert.equal(tagOnly.commits,0)
  assert.equal(tagOnly.history.tags.filter((v:any)=>v.remote==='missing').length,3)
  const selected=['v1.0.0','v1.1.0','v1.1.1'].map(v=>'refs/tags/'+v+':refs/tags/'+v)
  git('push','-q','--atomic','origin',...selected,'refs/heads/archive/baseline:refs/heads/archive/baseline')
  const after=history(['audit','--head',head,'--remote','origin','--keep','archive/baseline'],3)
  assert.ok(after.tags.every((v:any)=>v.remote==='same'))
  assert.equal(after.branches.find((b:any)=>b.name==='archive/baseline').remote,'same')
  assert.equal(remote('rev-parse','v1.0.0^{commit}'),changes[0])
  assert.equal(remote('rev-parse','v1.1.1^{commit}'),changes[2])
  assert.ok(after.findings.some((f:any)=>f.rule==='local_branch_only' && f.name==='feat/local-only'))
})

test('manual notes survive, stale plans and mismatched tickets cannot overwrite edits',t=>{
  const {p,write,read,plan,history,apply,auth,initial}=fixture(t)
  const args=['note','--kind','fixed','--text','修复导出']
  const preview=plan(args)
  assert.ok(!existsSync(join(p,'CHANGELOG.md')))
  const original='# History\r\n\r\n## [Unreleased]\r\n\r\n- manually written\r\n\r\n## [0.5.0] - 2026-01-01\r\n\r\nOld text.\r\n'
  write('CHANGELOG.md',original)
  const cmd=[...args,'--head',initial,'--apply']
  assert.equal(history([...cmd,'--plan',preview.plan,...auth],2).reason,'plan_changed')
  const fresh=plan(args)
  assert.equal(history([...cmd,'--plan',fresh.plan,'--ticket','wrong'],2).reason,'coordinator_only')
  assert.equal(read('CHANGELOG.md'),original)
  apply(args)
  const updated=read('CHANGELOG.md')
  assert.ok(updated.includes('manually written') && updated.endsWith('Old text.\r\n'))
  assert.ok(!updated.replaceAll('\r\n','').includes('\n'))
  assert.equal(history(['prepare','--version','0.5.0','--date','2026-02-01','--head',initial,'--approved'],2).status,'blocked')
  assert.equal(history(['tag','--tag','v2.0.0','--head',initial],2).status,'blocked')
})

test('version and remote mismatches stop delivery without moving any refs',t=>{
  const {git,remote,history,pre,write,save,bare,initial}=fixture(t)
  git('tag','v1.0.0',initial)
  write('CHANGELOG.md','# Versions\n\n## 1.0.0 - 2026-12-30\n\n- Initial.\n\n## 0.9.0 - 2026-12-01\n\n- Beta.\n')
  const head=save(['CHANGELOG.md'],'docs: history')
  bare()
  git('push','-q','origin',head+':refs/tags/v1.0.0')
  const out=pre(['--remote','origin'],2)
  assert.ok(out.history.findings.some((f:any)=>f.rule==='remote_tag_conflict'))
  assert.ok(out.history.findings.some((f:any)=>f.rule==='version_without_tag' && f.name==='0.9.0'))
  assert.equal(git('rev-parse','v1.0.0'),initial)
  assert.equal(remote('rev-parse','v1.0.0'),head)
  git('tag','v2.0.0',head)
  assert.equal(history(['tag','--tag','v1.0.0','--approved','--head',head],2).status,'blocked')
  assert.equal(history(['audit','--head',initial],2).reason,'head_changed')
})

test('remote not queried by default; conflicts, no-op and missing history are distinct',t=>{
  const {git,history,write,initial,save,bare}=fixture(t)
  write('app.ts','export const n=1\n')
  const head=save(['app.ts'],'feat: working version')
  bare()
  const local=history(['audit','--head',head])
  assert.equal(local.pending,null)
  assert.equal(local.target,'not_checked')
  git('push','-q','origin',initial+':refs/heads/main')
  assert.equal(history(['audit','--head',head,'--remote','origin']).pending,1)
  git('push','-q','origin',head+':refs/heads/main')
  assert.equal(history(['audit','--head',head,'--remote','origin']).pending,0)
  git('tag','v1.0.0',head)
  assert.equal(history(['audit','--head',head],3).findings[0].rule,'tag_without_version')
  const unsafe=new URL('https://github.com/owner/example.git')
  unsafe.username='demo'
  unsafe.password='example'
  git('remote','set-url','origin',unsafe.href)
  const reject=history(['audit','--head',head,'--remote','origin'],2)
  assert.equal(reject.reason,'unsafe_remote')
  assert.ok(!JSON.stringify(reject).includes('example@'))
})

test('an older log entry must never be attached to the newest main commit',t=>{
  const {git,write,save,history}=fixture(t)
  write('CHANGELOG.md','# History\n\n## 未发布\n\n## 2.0.0 - 2026-12-30\n\n- New\n\n## 1.0.0 - 2026-11-01\n\n- Old\n')
  const head=save(['CHANGELOG.md'],'docs: two versions')
  const result=history(['tag','--head',head,'--approved','--tag','v1.0.0'],2)
  assert.equal(result.reason,'verify_release_boundary')
  assert.equal(git('tag','--list'),'')
})

test('the first commit may include a local note, and a missing retained branch is reported',t=>{
  const {git,write,save,read,initial,history,pre,bare}=fixture(t,true)
  assert.match(read('CHANGELOG.md'),/首次可用版本/)
  assert.equal(git('rev-list','--count','HEAD'),'1')
  assert.equal(git('tag','--list'),'')
  assert.equal(history(['audit','--head',initial]).changelog.pendingNotes,true)
  assert.equal(pre(['--base',initial],2).reason,'no_new_commits')
  write('feature.mts','export const value = 1\n')
  const next=save(['feature.mts'],'feat: second change')
  bare()
  assert.equal(pre(['--remote','origin','--base',next],2).reason,'verify_remote_baseline')
  const incomplete=pre(['--remote','origin','--base',initial],2)
  assert.ok(incomplete.blocked.some((item:any)=>item.rule==='verify_remote_baseline'))
  assert.equal(git('rev-parse','HEAD'),next)
  assert.equal(history(['audit','--head',next,'--keep','release/1.0'],3).findings[0].rule,
    'requested_branch_not_found')
})
