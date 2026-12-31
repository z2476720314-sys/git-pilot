/** Plan and publish one already-tested branch by exact SHA. No commits, retries or release automation. */
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Blocked, check, git, gitEnv, hash, managed, noLink, raw, status } from './runtime.mts'
import { current } from './history.mts'

function parse(){
  return parseArgs({args:process.argv.slice(4),options:{
    repo:{type:'string'},account:{type:'string'},remote:{type:'string',default:'origin'},
    branch:{type:'string'},head:{type:'string'},base:{type:'string'},ticket:{type:'string'},
    plan:{type:'string'},approved:{type:'boolean'},'local-target':{type:'string'},
    'check-json':{type:'string',multiple:true}
  }}).values
}
type Args=ReturnType<typeof parse>
let attempts=0
const gitConfig=(root:string)=>hash(raw(root,['config','--null','--list','--show-origin']))
function config(key:string,value:string){
  const i=Number(gitEnv.GIT_CONFIG_COUNT??'0')
  check(Number.isInteger(i) && i>=0 && i<1000,'invalid_git_environment')
  gitEnv['GIT_CONFIG_KEY_'+i]=key
  gitEnv['GIT_CONFIG_VALUE_'+i]=value
  gitEnv.GIT_CONFIG_COUNT=String(i+1)
}
function destination(root:string,a:Args) {
  const remote=a.remote
  check(remote && /^[\w][\w-]*$/.test(remote),'invalid_remote')
  const url=git(root,'remote','get-url','--all',remote)
  check(!/[\r\n]/.test(url) && git(root,'remote','get-url','--push','--all',remote)===url &&
    git(root,'config','--get-all','remote.'+remote+'.url')===url,'remote_mismatch')
  const keys=git(root,'config','--name-only','--list').split('\n')
  check(!keys.some(k=>/^url\..*\.(push)?insteadof$/i.test(k)),'url_rewrite')
  if(a['local-target']){
    const local=a['local-target']
    check(!a.repo && isAbsolute(local) && !/^[\\/]{2}/.test(local) && isAbsolute(url) &&
      !/^[\\/]{2}/.test(url) && realpathSync(local)===realpathSync(url) &&
      git(url,'rev-parse','--is-bare-repository')==='true','expected_local_bare_repository')
  }else{
    check(a.repo && /^[a-zA-Z0-9_-][\w-]*\/[a-zA-Z0-9_-][\w.-]*$/.test(a.repo) &&
      [a.repo,a.repo+'.git'].includes(url.slice('https://github.com/'.length)) &&
      url.startsWith('https://github.com/'),'github_repository_mismatch')
  }
  return url
}
function transport(root:string,a:Args){
  const target=destination(root,a)
  for(const k of ['GITHUB_TOKEN','GH_TOKEN','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN',
    'GIT_ASKPASS','GIT_SSH_COMMAND'])delete gitEnv[k]
  config('push.followTags','false')
  config('push.gpgSign','false')
  config('http.extraHeader','')
  config('credential.helper','')
  if(a['local-target'])gitEnv.GIT_ALLOW_PROTOCOL='file'
  else{
    gitEnv.GIT_ALLOW_PROTOCOL='https'
    // Use the already authenticated CLI, only in child processes.
    const gh=spawnSync('gh',['api','--hostname','github.com','user','--jq','.login'],
      {cwd:root,env:{...gitEnv,GH_PROMPT_DISABLED:'1'},encoding:'utf8',timeout:30000,windowsHide:true})
    check(gh.status===0 && a.account && gh.stdout.trim().toLowerCase()===a.account.toLowerCase(),'check_github_account')
    config('credential.https://github.com.helper','!gh auth git-credential')
    config('http.https://github.com/.extraHeader','')
  }
  return target
}
function readiness(root:string,a:Args,url:string){
  check(a.branch && current(root,a.head)===a.branch && !status(root),'branch_or_checkout_changed')
  check(destination(root,a)===url,'remote_changed')
  const dir=git(root,'rev-parse','--absolute-git-dir')
  for(const m of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge',
    'BISECT_LOG','sequencer','index.lock'])check(!existsSync(join(dir,m)),'git_operation_in_progress')
  for(const h of ['pre-commit','prepare-commit-msg','commit-msg','post-commit','pre-push']){
    const path=git(root,'rev-parse','--git-path','hooks/'+h)
    check(!existsSync(resolve(root,path)),'review_active_hook')
  }
  const email=git(root,'config','--get','user.email')
  const user=email.match(/^(?:[0-9]+\+)?([a-z0-9-]+)@users\.noreply\.github\.com$/i)?.[1]
  const keys=git(root,'config','--name-only','--list').split('\n')
  check(user && (!a.account || user.toLowerCase()===a.account.toLowerCase()),'noreply_identity_required')
  if(keys.includes('user.name'))check(git(root,'config','--get','user.name').toLowerCase()===user.toLowerCase(),
    'name_must_match_github_handle')
  return gitConfig(root)
}
function checkAuthors(root:string,a:Args){
  const rows=git(root,'log','--format=%ae%x09%ce',a.head!,...(a.base?['^'+a.base]:[]))
  for(const line of rows.split('\n').filter(Boolean)){
    const accounts=line.split('\t')
    check(accounts.length===2 && accounts.every(v=>/^(?:\d+\+)?[\w[\]-]+@(?:users\.)?noreply\.github\.com$/i.test(v)),
      'review_outgoing_identity')
  }
}
function readback(root:string,url:string,branch:string){
  const ref='refs/heads/'+branch
  const out=git(root,'ls-remote','--heads',url,ref)
  if(!out)return null
  const [id,name]=out.split('\t')
  check(name===ref && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id),'invalid_readback')
  return id
}

function publish(root:string,action:string,a:Args) {
  const {head,branch}=a
  check(head && branch && current(root,head)===branch,'wrong_branch')
  const url=transport(root,a)
  if(action==='verify'){
    const received=readback(root,url,branch)
    return {status:received===head?'confirmed':'unconfirmed',branch,head,received}
  }
  const before=readiness(root,a,url)
  const commands=a['check-json']??[]
  for(const json of commands){
    const cmd=JSON.parse(json)
    check(Array.isArray(cmd) && cmd.length && cmd.every(s=>typeof s==='string' && !s.includes('\0')),
      'invalid_validation')
    const run=spawnSync(cmd[0],cmd.slice(1),{cwd:root,env:gitEnv,stdio:'ignore',timeout:300000,windowsHide:true})
    check(run.status===0 && !run.error,'validation_failed')
  }
  check(before===readiness(root,a,url),'validation_changed_state')
  const checker=fileURLToPath(new URL('./preflight.mts',import.meta.url))
  const result=spawnSync(process.execPath,[checker,root,'--branch',branch,'--head',head,
    '--remote',a.remote!,...(a.base?['--base',a.base]:[])],
    {cwd:root,env:gitEnv,encoding:'utf8',timeout:120000,windowsHide:true,maxBuffer:16*1024*1024})
  check(!result.error && [0,2,3].includes(result.status??1),'preflight_failed')
  const audit=JSON.parse(result.stdout)
  check(result.status!==2,'preflight_blocked')
  checkAuthors(root,a)
  const old=audit.history.remoteHead as string|null
  if(old===head)return {status:'confirmed',head,branch,received:head}
  const binding={repo:a.repo,account:a.account,branch,head,old,remote:a.remote,url,before,
    base:a.base,checks:commands,review:audit.review,findings:audit.history.findings}
  const plan=hash(JSON.stringify(binding))
  if(action==='plan')return {status:'planned',head,branch,base:a.base??null,remoteHead:old,
    plan,commits:audit.commits,checks:commands.length,review:audit.review,reviewCount:audit.reviewCount}
  check(a.approved && a.ticket && a.plan===plan,'review_plan_again')
  check(audit.reviewCount<=audit.review.length,'review_all_findings')
  const dbdir=join(root,'.git','git-pilot'), file=join(dbdir,'state.sqlite3')
  check(noLink(dbdir)?.isDirectory() && noLink(file)?.isFile(),'claim_first')
  const db=new DatabaseSync(file)
  try{
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE')
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    check(typeof row?.data==='string','missing_lease')
    const state=JSON.parse(row.data)
    check(state.state==='active' && state.holder===hash(a.ticket) && state.branch===branch &&
      state.head===head && !state.verify && !state.options && !state.parallel,'coordinator_only')
    const review=state.reviews?.push
    check(review?.status==='passed' && review.head===head && review.branch===branch &&
      review.base===(a.base??'root'),'push_review_required')
    check(!state.reviewBlocks?.['merge:'+head],
      'merge_changes_unresolved')
    check(before===readiness(root,a,url),'state_changed')
    // Record intent before transport. An interrupted attempt is not resubmitted.
    const attempt=join(dbdir,'push-'+hash(JSON.stringify([url,branch,head]))+'.json')
    check(!existsSync(attempt),'previous_attempt_verify_only')
    writeFileSync(attempt,JSON.stringify({head,branch,plan,status:'pending'}),{flag:'wx',mode:0o600})
    attempts=1
    const push=spawnSync('git',['-C',root,'push','--porcelain','--recurse-submodules=no',url,head+':refs/heads/'+branch],
      {env:gitEnv,timeout:120000,windowsHide:true,encoding:'utf8'})
    check(before===gitConfig(root) && destination(root,a)===url,'config_changed_after_push')
    const received=readback(root,url,branch)
    const stateName=received===head?'pushed':
      (!push.error && push.status!==0 && /^!\t/m.test(push.stdout??'') && received===old?'local_commit_only':'unconfirmed')
    const receipt={status:stateName,head,branch,received,plan}
    writeFileSync(attempt,JSON.stringify(receipt),{mode:0o600})
    db.exec('COMMIT')
    return receipt
  }finally{db.close()}
}

try{
  const root=managed(process.argv[2]||'')
  const command=process.argv[3]
  check(['plan','push','verify'].includes(command),'invalid_action')
  const out=publish(root,command,parse())
  console.log(JSON.stringify({...out,attempts}))
  if(out.status==='unconfirmed'||out.status==='local_commit_only')process.exitCode=3
}catch(e){
  console.log(JSON.stringify({status:attempts?'unconfirmed':'blocked',attempts,
    reason:e instanceof Blocked?e.message:'transport_or_validation_failed'}))
  process.exitCode=attempts?3:2
}
