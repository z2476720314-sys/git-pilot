/** Emit a decision for the host Agent. This command never merges, pushes or grants permission. */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Blocked, check, git, hash, managed, noLink, status, zlist } from './runtime.mts'
import { current, oid } from './history.mts'

const actions = {
  ask_merge: ['合并到本地 main，保留分支', '暂不合并，保留当前分支'],
  ask_push_pr_merge: ['推送任务分支、创建 PR，检查通过后合并', '只推送并创建 PR', '暂不推送或合并'],
  ask_pr_merge: ['创建 PR，检查通过后合并', '只创建 PR', '暂不创建或合并'],
  ask_pr_merge_only: ['合并当前 PR，保留分支', '暂不合并'],
}
function parse(){
  return parseArgs({args:process.argv.slice(3),options:{
    head:{type:'string'},base:{type:'string'},ticket:{type:'string'},
    checks:{type:'string',default:'pending'},authorized:{type:'boolean'},
    'remote-state':{type:'string',default:'unknown'},'remote-head':{type:'string'},
    pr:{type:'string'},record:{type:'string'},id:{type:'string'},
  }}).values
}
type Args=ReturnType<typeof parse>
type Notice={id:string; scope:string; state:string; source:string; target:string; task:string; time:number}
type State={state:string;holder:string;task:string;branch:string;head:string;verify?:unknown;
  reviewBlocks?:Record<string,unknown>
  reviews?:Record<string,{status:string;branch:string;head:string;base:string}>;
  parallel?:unknown;options?:unknown;revision:number;updated:number;mergeNotice?:Notice}
function assess(root:string,a:Args,s:State){
  check(s.state==='active' && a.ticket && s.holder===hash(a.ticket),'coordinator_only')
  const branch=current(root,a.head)
  const head=a.head!
  const base=a.base
  check(branch===s.branch && head===s.head,'head_changed')
  check(base && oid.test(base),'full_base_required')
  const target='main'
  const idle=(action:string)=>{
    check(!a.record,'decision_no_longer_available')
    return {action,branch,head,target,base}
  }
  if(branch===target)return idle('already_on_main')
  if(s.task!==branch || s.verify || s.parallel || s.options)return idle('work_in_progress')
  if(git(root,'worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).length!==1)
    return idle('review_worktrees')
  for(const f of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','index.lock',
    'rebase-apply','rebase-merge','sequencer']){
    if(existsSync(join(root,'.git',f)))return idle('work_in_progress')
  }
  if(status(root))return idle('dirty')
  const remotes=git(root,'remote').split('\n').filter(Boolean)
  const online=remotes.length>0
  if(online && !remotes.includes('origin'))return idle('verify_remote')
  const ref=online?'refs/remotes/origin/main':'refs/heads/main'
  const actual=git(root,'for-each-ref','--format=%(objectname)',ref)
  if(!actual)return idle('verify_base')
  check(actual===base,'base_changed')
  if(git(root,'rev-parse','--is-shallow-repository')!=='false')return idle('check_history')
  const [behind,ahead]=git(root,'rev-list','--left-right','--count',base+'...'+head).split(/\s+/).map(Number)
  if(!ahead)return idle('already_included')
  let action:keyof typeof actions='ask_merge'
  let destination='local'
  if(online){
    const url=git(root,'remote','get-url','--all','origin')
    if(!url || url.includes('\n') || url!==git(root,'remote','get-url','--push','--all','origin'))
      return idle('verify_remote')
    destination=hash(url)
    const stage=a['remote-state']
    if(stage==='unpublished' && !a.pr && !a['remote-head']) action='ask_push_pr_merge'
    else if(a['remote-head']!==head)return idle('verify_remote')
    else if(stage==='pushed' && !a.pr)action='ask_pr_merge'
    else if(a.pr && /^[1-9]\d*$/.test(a.pr)){
      if(['pending','blocked','draft','closed','merged'].includes(stage))return idle('pr_'+stage)
      if(stage!=='ready')return idle('verify_remote')
      action='ask_pr_merge_only'
    }else return idle('verify_remote')
  }
  if(behind)return idle('check_base_changes')
  if(a.checks!=='passed')return idle(a.checks==='failed'?'checks_failed':'checks_pending')
  const files=zlist(git(root,'diff','--no-ext-diff','--no-textconv','--name-only','-z',base,head)).length
  if(!files)return idle('no_file_changes')
  const merge=s.reviews?.merge
  if(!merge || merge.branch!==branch || merge.head!==head || merge.base!==base ||
     merge.status!=='passed')return idle('merge_review_required')
  if(s.reviewBlocks?.['push:'+head])
    return idle('push_changes_unresolved')
  const scope=hash(JSON.stringify([destination,branch,head,target,base]))
  const id=hash(JSON.stringify([scope,action,a.pr]))
  const prior=s.mergeNotice
  const summary={branch,head,target,base,commits:ahead,files,pr:a.pr,id}
  if(a.authorized){
    check(!a.record,'conflicting_inputs')
    return {...summary,action:'already_authorized'}
  }
  if(a.record){
    check(a.id===id && ['asked','deferred'].includes(a.record),'stale_decision')
    check(!(prior?.scope===scope && prior.state==='deferred' && a.record==='asked'),'decision_deferred')
    s.mergeNotice={id,scope,state:a.record,task:branch,source:head,target:base,time:Math.floor(Date.now()/1000)}
    return {...summary,action:'recorded'}
  }
  if(prior?.scope===scope && prior.state==='deferred')return {...summary,action:'deferred'}
  if(prior?.id===id && prior.state==='asked')return {...summary,action:'already_asked'}
  const question=branch+' → '+target+'，'+ahead+' 个提交，'+files+' 个文件，验收通过。'+
    (a.pr?'PR #'+a.pr+' ':'')+'本次如何处理？'
  return {...summary,action,question,choices:actions[action]}
}
try{
  const root=managed(process.argv[2]||'')
  const a=parse()
  const dir=join(root,'.git','git-pilot')
  const file=join(dir,'state.sqlite3')
  check(noLink(dir)?.isDirectory() && noLink(file)?.isFile(),'claim_first')
  const db=new DatabaseSync(file,{readOnly:!a.record})
  try{
    db.exec('PRAGMA busy_timeout=10000')
    if(a.record)db.exec('BEGIN IMMEDIATE')
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    check(typeof row?.data==='string','claim_first')
    const state:State=JSON.parse(row.data)
    const result=assess(root,a,state)
    if(a.record){
      state.updated=Math.floor(Date.now()/1000)
      state.revision++
      db.prepare('UPDATE pilot SET data=? WHERE id=1').run(JSON.stringify(state))
      db.exec('COMMIT')
    }
    console.log(JSON.stringify(result))
  }finally{db.close()}
}catch(error){
  console.log(JSON.stringify({status:'blocked',reason:error instanceof Blocked?error.message:'check_arguments_or_state'}))
  process.exitCode=2
}
