import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {writeFileSync,readFileSync,realpathSync,mkdtempSync,lstatSync,rmSync,mkdirSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {hash} from '../scripts/runtime.mts'
import {recordReview} from './review-fixture.mts'

const tools=fileURLToPath(new URL('../scripts/',import.meta.url))
function project(t:TestContext){
  const parent=realpathSync(tmpdir())
  const tmp=mkdtempSync(join(parent,'pilot-publish-'))
  t.after(()=>{
    assert.equal(realpathSync(tmp),tmp)
    assert.equal(dirname(tmp),parent)
    assert.ok(basename(tmp).startsWith('pilot-publish-') && !lstatSync(tmp).isSymbolicLink())
    rmSync(tmp,{recursive:true})
  })
  const root=join(tmp,'app'), target=join(tmp,'remote.git'),other=join(tmp,'second.git')
  const env={...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',PYTHONUTF8:'1'}
  function run(exe:string,argv:string[],code=0){
    const r=spawnSync(exe,argv,{cwd:tmp,env,encoding:'utf8',timeout:60000,windowsHide:true})
    assert.ifError(r.error)
    assert.equal(r.status,code,basename(exe)+' failed '+r.status+' '+r.stdout.match(/"reason":\s*"[^"]+"/)?.[0])
    return r.stdout.trim()
  }
  const py=process.platform==='win32'?'py':'python3'
  function invoke(name:string,args:string[],code=0){
    return JSON.parse(run(py,[...(py==='py'?['-3']:[]),'-B',join(tools,name+'.py'),root,...args],code))
  }
  const local=(args:string[],code=0)=>invoke('local_git',args,code)
  const git=(...a:string[])=>run('git',['-C',root,...a])
  const remote=(...a:string[])=>run('git',['-C',target,...a])
  const write=(file:string,value:string)=>writeFileSync(join(root,file),value)
  invoke('init_project',['--apply'])
  git('config','user.name','pilot-test')
  git('config','user.email','123+pilot-test@users.noreply.github.com')
  const auth=['--ticket',local(['claim','--task','feat/demo']).ticket]
  write('README.md','# Test\n')
  write('CHANGELOG.md','# History\n\n## 未发布\n\n- New.\n')
  const save=(files:string[])=>{
    const info=local(['inspect'])
    const paths=files.flatMap(f=>['--file',f])
    local(['stage',...auth,...paths])
    recordReview(root,auth,'commit',info.head,git('write-tree'))
    return local(['save',...auth,...paths,'--message','feat: local update','--base',info.head,
      '--branch',info.branch,'--tree',git('write-tree')]).head as string
  }
  const initial=save(['.gitignore','.gitattributes','README.md','CHANGELOG.md'])
  for(const folder of [target,other])run('git',['init','-q','--bare','--template=','--initial-branch=main',folder])
  const publish=(action:string,h:string,extra:string[]=[],code=0)=>{
    const result=run(process.execPath,[join(tools,'publish.mts'),root,action,'--local-target',target,
      '--branch','main','--head',h,...extra],code)
    return JSON.parse(result)
  }
  return {root,target,other,write,local,git,remote,save,auth,publish,initial}
}

test('three privacy gates reject private paths, raw data, staged replacements and private commits',t=>{
  const {git,local,auth,write,initial,root}=project(t)
  const secret='ghp_'+'x'.repeat(38)
  const stage=['stage',...auth,'--file','app.ts']
  write('app.ts',secret)
  const stopped=local(stage,2)
  assert.equal(stopped.reason,'privacy_secret')
  assert.ok(!JSON.stringify(stopped).includes(secret))
  assert.equal(git('diff','--cached','--name-only'),'')
  write('app.ts','export const source = process.env.CONFIG\n')
  local(stage)
  write('app.ts',secret)
  git('add','--','app.ts')
  write('app.ts','export const source = process.env.CONFIG\n')
  const save=['save',...auth,'--branch','main','--base',initial,'--message','fix: data',
    '--file','app.ts','--tree',git('write-tree')]
  assert.equal(local(save,2).reason,'privacy_secret')
  assert.equal(git('rev-parse','HEAD'),initial)
  assert.equal(readFileSync(join(root,'app.ts'),'utf8'),'export const source = process.env.CONFIG\n')
  git('commit','-qm','test: synthetic data')
  const out=spawnSync(process.execPath,[join(tools,'privacy.mts'),root,'commit',git('rev-parse','HEAD'),'app.ts'],
    {encoding:'utf8',windowsHide:true})
  assert.equal(out.status,2)
  assert.ok(!out.stdout.includes(secret))
})

test('forced local rules are blocked even after removal from the tip',t=>{
  const {git,local,auth,target,initial,publish,remote}=project(t)
  git('add','-f','--','AGENTS.md')
  const rejected=local(['save',...auth,'--branch','main','--base',initial,
    '--tree',git('write-tree'),'--message','test: local only','--file','AGENTS.md'],2)
  assert.equal(rejected.reason,'local_agent_rules')
  git('commit','-qm','test: synthetic local rules')
  git('rm','--cached','--','AGENTS.md')
  git('commit','-qm','test: remove local rules')
  git('remote','add','origin',target)
  const result=publish('plan',git('rev-parse','HEAD'),[],2)
  assert.equal(result.reason,'preflight_blocked')
  assert.equal(result.attempts,0)
  assert.equal(remote('for-each-ref'),'')
})

test('multiple verified local commits, first push and one bounded readback; no implicit tag push',t=>{
  const {root,git,remote,write,save,target,auth,publish}=project(t)
  write('app.ts','export const first=1\n')
  save(['app.ts'])
  write('app.ts','export const second=2\n')
  const head=save(['app.ts'])
  git('config','push.followTags','true')
  git('tag','-a','v1.0.0','-m','fixture')
  git('remote','add','origin',target)
  const extra=['--check-json',JSON.stringify([process.execPath,'--version'])]
  const plan=publish('plan',head,extra)
  assert.equal(plan.commits,3)
  assert.equal(remote('for-each-ref'),'')
  const run=['--approved','--plan',plan.plan,...auth,...extra]
  const missing=publish('push',head,run,2)
  assert.equal(missing.reason,'push_review_required')
  assert.equal(missing.attempts,0)
  assert.equal(remote('for-each-ref'),'')
  const scope=recordReview(root,auth,'push','root',head)
  assert.equal(scope.commits,3)
  const receipt=publish('push',head,run)
  assert.equal(receipt.status,'pushed')
  assert.equal(receipt.attempts,1)
  assert.equal(remote('rev-parse','main'),head)
  assert.equal(remote('tag','--list'),'')
  assert.equal(remote('log','--all','--format=%H','--','AGENTS.md'),'')
  assert.equal(publish('push',head,run).attempts,0)
  assert.equal(publish('verify',head).status,'confirmed')
})

test('a different destination, hook, failed validation or remote drift blocks before writing',t=>{
  const {root,git,remote,write,target,other,auth,publish,initial}=project(t)
  git('remote','add','origin',target)
  const plan=publish('plan',initial)
  const run=['--approved','--plan',plan.plan,...auth]
  git('remote','set-url','--push','origin',other)
  assert.equal(publish('push',initial,run,2).attempts,0)
  git('remote','set-url','--push','origin',target)
  git('config','user.email','test@example.org')
  assert.equal(publish('plan',initial,[],2).attempts,0)
  git('config','user.email','123+pilot-test@users.noreply.github.com')
  mkdirSync(join(root,'.git','hooks'),{recursive:true})
  write('.git/hooks/pre-push','exit 1\n')
  assert.equal(publish('plan',initial,[],2).attempts,0)
  git('config','core.hooksPath','.git/no-hooks')
  const changed=['--check-json',JSON.stringify([process.execPath,'-e',"require('node:fs').writeFileSync('scratch.txt','new')"])]
  assert.equal(publish('plan',initial,changed,2).attempts,0)
  assert.equal(remote('for-each-ref'),'')
})

test('an interrupted push remains pending until a targeted readback; never replay it',t=>{
  const {git,remote,root,target,auth,publish,initial}=project(t)
  git('remote','add','origin',target)
  const planned=publish('plan',initial)
  const args=['--approved','--plan',planned.plan,...auth]
  recordReview(root,auth,'push','root',initial)
  const pending=hash(JSON.stringify([git('remote','get-url','origin'),'main',initial]))
  writeFileSync(join(root,'.git','git-pilot','push-'+pending+'.json'),'{"status":"pending"}')
  const duplicate=publish('push',initial,args,2)
  assert.equal(duplicate.reason,'previous_attempt_verify_only')
  assert.equal(duplicate.attempts,0)
  assert.equal(publish('verify',initial,[],3).status,'unconfirmed')
  assert.equal(remote('for-each-ref'),'')
})

test('an unexpected remote commit invalidates an earlier plan',t=>{
  const {git,remote,target,auth,publish,initial,write,save}=project(t)
  write('output.txt','v2\n')
  const head=save(['output.txt'])
  git('remote','add','origin',target)
  const plan=publish('plan',head)
  git('push','-q','origin',initial+':refs/heads/main')
  const blocked=publish('push',head,['--approved','--plan',plan.plan,...auth],2)
  assert.equal(blocked.attempts,0)
  assert.equal(remote('rev-parse','main'),initial)
})
