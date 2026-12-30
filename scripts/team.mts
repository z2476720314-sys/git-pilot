/** Same SQLite transaction and coordinator as local_git.py. All edits are opt-in. */
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { join, basename, resolve } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { Blocked, canonical, check, exact, git, hash, managed, noLink, nonce,
  snapshot, splitChanges, status, zlist } from './runtime.mts'
import { variants } from './variants.mts'

function parse() {
  return parseArgs({args:process.argv.slice(4), options:{
    ticket:{type:'string'}, agent:{type:'string'}, file:{type:'string',multiple:true},
    base:{type:'string'}, round:{type:'string'}, note:{type:'string'}, hold:{type:'boolean'},
    revision:{type:'string'}, 'confirmed-stopped':{type:'boolean'}, 'keep-edits':{type:'boolean'},
    label:{type:'string',multiple:true}, mode:{type:'string'}, brief:{type:'string'}, entry:{type:'string'},
    'confirmed-cleanup':{type:'boolean'}, 'confirmed-by-user':{type:'boolean'}, 'discard-all':{type:'boolean'}
  }}).values
}
export type Args = ReturnType<typeof parse>
type Job = {state:string; files:string[]; holder?:string; updated:number; changed?:string[]; holdReason?:string;
  reviewed?:Record<string,string|null>; note?:string; commit?:string}
type Parallel = {id:string; base:string; phase:string; jobs:Record<string,Job>; queue:string[]}
export type Choice = {state:string; path?:string; holder?:string; head?:string; note?:string;
  entry?:string; files?:string[]; manifest?:Record<string,string|null>}
export type Options = {id:string; base:string; mode:string; brief:string; items:Record<string,Choice>;
  choice?:string; applied?:boolean}
export type State = {task:string; holder:string; state:string; branch:string; head:string;
  revision:number; updated:number; verify?:unknown; parallel?:Parallel; options?:Options}
export type Context = {root:string; action:string; args:Args; state:State; mutated:boolean}
export type Reply = Record<string,unknown>
const shared = /^(agents\.md|\.gitignore|\.gitattributes|\.npmrc|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|go\.(mod|sum)|pyproject\.toml|requirements\.txt|cargo\.(toml|lock)|uv\.lock|pom\.xml|composer\.(lock|json)|tsconfig\.json)$/i
const own = (x: object, key:string) => Object.hasOwn(x,key)
function canonicalSpelling(root:string,name:string,known:string[]) {
  exact(root,name)
  const parts = name.split('/')
  let parent = root
  for (const [i, part] of parts.entries()) {
    if (process.platform === 'win32' && existsSync(parent)) {
      parts[i] = readdirSync(parent).find(x=>canonical(x)===canonical(part)) ?? part
    }
    if (i < parts.length-1) {
      const prefix = canonical(parts.slice(0,i+1).join('/'))+'/'
      const match = known.find(f=>canonical(f).startsWith(prefix))
      if (match) parts[i]=match.split('/')[i]
    }
    parent=join(parent,parts[i])
  }
  return parts.join('/')
}
function parallel(ctx: Context):Reply {
  const {root,action,args:a,state:s}=ctx
  check(!s.options,'options_active')
  if (action==='parallel-open') {
    check(!s.parallel && a.base===s.head && s.branch===s.task && !status(root),'need_clean_task_branch')
    s.parallel={id:nonce(10),phase:'editing',base:s.head,jobs:{},queue:[]}
    return {status:'parallel_open',round:s.parallel.id}
  }
  const pool=s.parallel
  check(pool,'no_parallel_round')
  const jobs=pool.jobs
  const now=Math.floor(Date.now()/1000)
  if (['reserve','check-files','submit'].includes(action)) {
    check(pool.phase==='editing' && !git(root,'diff','--cached','--name-only'), 'not_editing')
    if (action==='reserve') {
      const agent=a.agent
      check(agent && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(agent) && !own(jobs,agent),'agent_already_registered_or_invalid')
      check(a.round===pool.id && a.file?.length,'round_and_files_required')
      const known=Object.values(jobs).flatMap(v=>v.files)
      const files=a.file.map(rawName=>{
        const name=canonicalSpelling(root,rawName,known)
        exact(root,name)
        const k=canonical(name)
        check(!shared.test(basename(k)) && !k.startsWith('.github/'),'coordinator_only_file')
        check(!known.some(other=>{
          const b=canonical(other)
          return k===b || k.startsWith(b+'/') || b.startsWith(k+'/')
        }),'file_busy')
        known.push(name)
        return name
      })
      check(!git(root,'--literal-pathspecs','status','--porcelain','-z','--ignored','-uall','--',...files),
        'preexisting_edits')
      const ticket=nonce()
      jobs[agent]={files,holder:hash(ticket),state:'editing',updated:now}
      return {status:'reserved',agent,files,ticket}
    }
    const pair=Object.entries(jobs).find(([,j])=>a.ticket && j.holder===hash(a.ticket))
    check(pair,'invalid_worker_ticket')
    const [agent,job]=pair
    job.updated=now
    if (action==='check-files') {
      check(a.file?.length && a.file.every(n=>job.files.includes(n) && exact(root,n)), 'outside_assignment')
      return {status:'permitted',files:a.file}
    }
    check(a.note?.trim() && a.note.length<=500,'test_note_required')
    job.note=a.note
    if (a.hold) job.state='held'
    else {
      const changes=git(root,'--literal-pathspecs','status','--porcelain=v1','-z','--no-renames','-uall','--',...job.files)
      const names=splitChanges(changes)
      check(names.length && names.every(n=>job.files.includes(n)),'check_changed_paths')
      job.reviewed=snapshot(root,names)
      job.changed=names
      job.state='ready'
      pool.queue.push(agent)
    }
    delete job.holder
    return {status:job.state,agent}
  }
  if (action==='stop-worker') {
    check(a.agent && own(jobs,a.agent) && jobs[a.agent].state==='editing' &&
      a['confirmed-stopped'] && Number(a.revision)===s.revision,'confirm_current_worker')
    delete jobs[a.agent].holder
    jobs[a.agent].state='held'
    return {status:'held'}
  }
  check(!Object.values(jobs).some(j=>j.state==='editing'),'workers_active')
  if (action==='defer') {
    const id = pool.queue[0]
    check(pool.phase==='integrating' && id && id===a.agent && jobs[id]?.state==='ready'
      && Number(a.revision)===s.revision, 'check_queue_head_and_revision')
    check(!git(root,'diff','--cached','--name-only'), 'preserve_existing_index')
    check(a.note?.trim() && a.note.length<=500,'reason_required')
    // Preserve the worktree, review record and the order of all remaining jobs.
    const job=jobs[id]
    job.state='held'
    job.holdReason=a.note
    job.updated=now
    pool.queue.shift()
    return {status:'held',agent:id,next:pool.queue[0]??null}
  }
  if (action==='parallel-close') {
    check(!git(root,'diff','--cached','--name-only'),'review_existing_index')
    pool.phase='integrating'
    return {status:'queue_ready',queue:pool.queue}
  }
  check(action==='parallel-end','unknown_action')
  check(!pool.queue.length || a['keep-edits'],'pending_commits')
  const preserved=Object.keys(jobs).filter(k=>jobs[k].state!=='saved')
  delete s.parallel
  return {status:'parallel_ended',preserved}
}

function run(ctx:Context) {
  const {root,state:s,action,args:a}=ctx
  check(s.state==='active' && !s.verify,'no_active_coordinator_or_verification_busy')
  check(s.head===git(root,'rev-parse','--verify','HEAD^{commit}') &&
    git(root,'symbolic-ref','HEAD')==='refs/heads/'+s.branch,'branch_or_head_changed')
  for(const marker of ['index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD',
    'rebase-apply','rebase-merge','sequencer','BISECT_LOG']){
    check(!existsSync(join(root,'.git',marker)),'operation_in_progress')
  }
  const trees=git(root,'worktree','list','--porcelain','-z').split('\0\0').filter(Boolean)
  const extra=s.options?.mode==='code'?Object.values(s.options.items).filter(j=>j.path):[]
  check(trees.length===extra.length+1,'unexpected_worktree_inspect_first')
  for (const item of extra) {
    check(trees.slice(1).some(t=>{
      const fields=zlist(t)
      return resolve(fields[0].slice(9))===item.path && fields.includes('detached') &&
        fields.includes('HEAD '+item.head) && !fields.some(f=>f.startsWith('locked'))
    }),'candidate_worktree_changed')
  }
  if (!['reserve','check-files','submit','option-claim','option-check','option-submit'].includes(action)){
    check(a.ticket && hash(a.ticket)===s.holder,'coordinator_only')
  }
  return action.startsWith('option') ? variants(ctx) : parallel(ctx)
}

let ctx:Context|undefined
try {
  const root=managed(process.argv[2] || '')
  const args=parse()
  const file=join(root,'.git','git-pilot','state.sqlite3')
  check(noLink(join(root,'.git','git-pilot'))?.isDirectory() && noLink(file)?.isFile(),'claim_first')
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE')
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    check(row && typeof row.data==='string','claim_first')
    const state:State=JSON.parse(row.data)
    ctx={root,action:process.argv[3],args,state,mutated:false}
    const result=run(ctx)
    state.updated=Math.floor(Date.now()/1000)
    state.revision++
    db.prepare('UPDATE pilot SET data=? WHERE id=1').run(JSON.stringify(state))
    db.exec('COMMIT')
    console.log(JSON.stringify({...result,revision:state.revision}))
  } finally { db.close() }
} catch (error) {
  const missing=!!ctx?.mutated
  console.log(JSON.stringify({status:missing?'unconfirmed':'blocked',
    reason:error instanceof Blocked?error.message:'check_arguments_runtime_or_state'}))
  process.exitCode=missing?3:2
}
