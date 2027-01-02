/** Inspect a pinned review scope; store a real reviewer's structured verdict locally. */
import { DatabaseSync } from 'node:sqlite'
import { readSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { current, oid } from './history.mts'
import { Blocked, check, git, hash, managed, noLink, raw, status, zlist } from './runtime.mts'

type Phase = 'commit'|'push'|'merge'
type Role = 'author'|'independent'
type Receipt = {
  branch:string; head:string; base:string; status:string; role:Role; reviewer:string
  id:string; risk:string; digest:string; blockers:number; warnings:number; time:number; commits:number
}
type State = {
  state:string; holder:string; branch:string; head:string; task:string
  revision:number; updated:number; verify?:unknown
  options?:{choice?:string;items:Record<string,unknown>;mode:string;applied?:boolean}
  parallel?:{phase:string;jobs:Record<string,unknown>}; reviews?:Partial<Record<Phase,Receipt>>
  reviewAuthors?:string[];reviewStrict?:boolean;reviewBlocks?:Record<string,Receipt>
}

const args=parseArgs({args:process.argv.slice(3),options:{
  phase:{type:'string'},base:{type:'string'},head:{type:'string'},ticket:{type:'string'},
  record:{type:'boolean'},strict:{type:'boolean'},brief:{type:'boolean'}
}}).values

function context(root:string,phase:Phase,base:string,head:string,s:State){
  const branch=current(root,phase==='commit'?base:head,phase==='commit')
  check(s.state==='active' && args.ticket && hash(args.ticket)===s.holder,'coordinator_only')
  check(branch===s.branch && s.head===(phase==='commit'?base:head),'scope_changed')
  const picked=s.options?.choice && Object.hasOwn(s.options.items,s.options.choice) &&
    (s.options.mode==='preview'||s.options.applied)
  check((!s.options || (phase==='commit'&&picked)) && !s.verify && (!s.parallel ||
    (phase==='commit' && s.parallel.phase==='integrating')), 'collaboration_in_progress')
  for(const marker of ['index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_LOG']){
    check(!existsSync(join(root,'.git',marker)),'operation_in_progress')
  }
  if(phase==='commit'){
    check(git(root,'write-tree')===head,'staged_tree_changed')
  }else{
    check(!status(root),'dirty_workspace')
    check(git(root,'rev-parse','--is-shallow-repository')==='false','incomplete_history')
    if(base!=='root') check(git(root,'merge-base',base,head)===base,'base_not_ancestor')
    if(phase==='merge'){
      check(branch!=='main' && branch===s.task,'not_task_branch')
      const ref=git(root,'remote')?'refs/remotes/origin/main':'refs/heads/main'
      check(git(root,'rev-parse','--verify',ref)===base,'base_changed')
    }
  }
  return branch
}

function scopeId(root:string,s:State,phase:Phase,branch:string,base:string,head:string,risk:string){
  return hash(JSON.stringify([root,s.task,phase,branch,base,head,risk]))
}

function describe(root:string,phase:Phase,base:string,head:string,branch:string,s:State){
  const flags=['--no-renames','--no-ext-diff','--no-textconv','--numstat','-z']
  const range=base==='root'?[head]:[head,'^'+base]
  const listing=phase==='push'
    ?git(root,'log','--root','--diff-merges=first-parent','--format=',...flags,...range,'--')
    :git(root,'diff',...flags,base==='unborn'
      ?raw(root,['hash-object','-t','tree','--stdin'],Buffer.alloc(0)).toString().trim():base,head,'--')
  const files=new Set<string>()
  let added=0,deleted=0,binary=false
  for(const entry of zlist(listing)){
    const row=entry.replace(/^\n+/,'')
    if(!row)continue
    const match=row.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/)
    check(match,'invalid_review_diff')
    if(match[1]==='-')binary=true
    else{added+=Number(match[1]);deleted+=Number(match[2])}
    files.add(match[3])
  }
  check(files.size>0,'no_diff_to_review')
  const paths=[...files].sort()
  const signals=new Set<string>()
  const docsOnly=paths.every(p=>/^(?:(?:README|CHANGELOG|CONTRIBUTING|HISTORY)(?:\.[\w-]+)?|docs\/.+)\.(?:md|rst)$/i.test(p)
    && !/(^|\/)(?:AGENTS(?:\.override)?|SKILL)\.md$/i.test(p))
  for(const file of paths){
    if(/(?:auth|token|session|permission|credential|security|privacy|payment|billing|login)/i.test(file))signals.add('identity_or_money')
    if(/(?:migration|schema|storage|database|batch|sync|publish|deploy|workflow|release|\.sql$|^\.github\/)/i.test(file))signals.add('data_or_delivery')
    if(/(?:^|\/)(?:package(?:-lock)?\.json|.*\.lock|(?:requirements|constraints).*\.txt|pyproject\.toml|go\.mod|Dockerfile|CMakeLists\.txt|SKILL\.md)$/i.test(file))signals.add('dependencies')
    if(base!=='unborn' && /(?:^|\/)AGENTS(?:\.override)?\.md$/i.test(file))signals.add('agent_rules')
  }
  if(binary)signals.add('binary')
  if(added+deleted>=500 || files.size>=15)signals.add('large_change')
  if(args.strict || s.parallel || s.reviewStrict)signals.add('task_risk')
  const hasTests=paths.some(f=>/(?:^|\/)(?:tests?|__tests__)\/|[._](test|spec)\.|(^|\/)test_/.test(f))
  const risk=signals.size?'strict':docsOnly?'light':'standard'
  const independent=phase==='merge' && risk!=='light'
  const topics=['correctness','coverage']
  if(risk!=='light')topics.push('failures','compatibility')
  if(risk==='strict')topics.push('security','performance','architecture')
  const id=scopeId(root,s,phase,branch,base,head,risk)
  return {id,phase,branch,base,head,risk,independent,topics,signals:[...signals],
    files:paths,added,deleted,hasTests,
    commits:phase==='commit'?1:Number(git(root,'rev-list','--count',...range))}
}

function readReport(){
  const bytes=Buffer.alloc(65537)
  let n=0
  while(n<bytes.length){
    const count=readSync(0,bytes,n,bytes.length-n,null)
    if(!count)break
    n+=count
  }
  check(n>0 && n<=65536,'expected_review_report')
  return bytes.toString('utf8',0,n).replace(/^\uFEFF/,'').trim()
}

function blockKey(phase:Phase,base:string,head:string){
  return phase==='commit'?phase+':'+base+':'+head:phase+':'+head
}

function validName(name:unknown):name is string {
  return typeof name==='string' && /^[a-z0-9][a-z0-9_.-]{1,60}$/i.test(name)
    && name!==args.ticket && !/^[0-9a-f]{40,}$/i.test(name)
}

function record(scope:ReturnType<typeof describe>,s:State,report:string):Receipt {
  const evidence=JSON.parse(report)
  check(evidence && typeof evidence==='object' && !Array.isArray(evidence),'bad_review_format')
  check(evidence.scopeId===scope.id,'stale_review_scope')
  const {reviewer,role,verdict,coverage,findings}=evidence
  check(validName(reviewer) && (role==='author'||role==='independent'),'reviewer_required')
  check(['pass','changes'].includes(verdict) && Array.isArray(findings) && findings.length<=200,'invalid_verdict')
  const key=blockKey(scope.phase,scope.base,scope.head)
  const previous=s.reviewBlocks?.[key]
  if(previous && previous.id!==scope.id){
    // Never clear a wider review by silently changing the base or risk level.
    // When the target has advanced, require an explicit recheck of both ranges.
    check(evidence.resolves===previous.digest && evidence.previousScopeId===previous.id &&
      typeof evidence.resolution==='string' && evidence.resolution.trim().length>=8 &&
      (scope.phase==='merge' || previous.base===scope.base || scope.base==='root'),
      'resolve_original_scope_first')
  }
  let blockers=0
  for(const finding of findings){
    check(finding && ['P0','P1','P2','P3'].includes(finding.severity) &&
      typeof finding.summary==='string' && finding.summary.trim() &&
      typeof finding.path==='string' && finding.path.length>0,'invalid_finding')
    if(['P0','P1'].includes(finding.severity))blockers++
  }
  if(verdict==='pass' && !blockers){
    check(coverage && typeof coverage==='object' && scope.topics.every(t=>
      typeof coverage[t]==='string' && coverage[t].trim().length>=8),'review_evidence_required')
  }
  const authors=new Set(s.reviewAuthors??[])
  if(role==='author')authors.add(reviewer.toLowerCase())
  const independentCommit=scope.phase==='commit' && role==='independent'
  if(independentCommit){
    check(validName(evidence.author),'commit_author_required')
    authors.add(evidence.author.toLowerCase())
  }
  for(const name of Object.keys(s.parallel?.jobs??{}))authors.add(name.toLowerCase())
  s.reviewAuthors=[...authors]
  if(s.reviews?.merge && s.reviews.merge.risk!=='light' &&
    authors.has(s.reviews.merge.reviewer.toLowerCase())) delete s.reviews.merge
  if(scope.risk==='strict' && !s.reviewStrict){
    s.reviewStrict=true
    for(const key of ['commit','push','merge'] as const){
      if(s.reviews?.[key]?.risk!=='strict' && s.reviews)delete s.reviews[key]
    }
  }
  const sameAuthor=authors.has(reviewer.toLowerCase())
  const status=blockers || verdict==='changes'?'changes_required':
    (scope.independent || independentCommit) && (role!=='independent'||sameAuthor)?'independent_review_required':'passed'
  // Retain identifiers and counts, never source lines, credentials or raw review text.
  const receipt={id:scope.id,base:scope.base,branch:scope.branch,head:scope.head,risk:scope.risk,
    reviewer,role,status,digest:hash(report),blockers,warnings:findings.length-blockers,commits:scope.commits,
    time:Math.floor(Date.now()/1000)}
  s.reviewBlocks??={}
  if(previous && status==='passed'){
    check(evidence.resolves===previous.digest && typeof evidence.resolution==='string' &&
      evidence.resolution.trim().length>=8,'explain_prior_blockers')
    delete s.reviewBlocks[key]
  }else if(status==='changes_required')s.reviewBlocks[key]=receipt
  return receipt
}

try{
  const root=managed(process.argv[2]||'')
  const {phase,base,head}=args
  check(phase==='commit'||phase==='push'||phase==='merge','unknown_phase')
  check(head && oid.test(head) && base && (oid.test(base) ||
    (phase==='commit' && base==='unborn') || (phase==='push' && base==='root')),'pinned_scope_required')
  const dir=join(root,'.git','git-pilot')
  const file=join(dir,'state.sqlite3')
  check(noLink(dir)?.isDirectory() && noLink(file)?.isFile(),'claim_first')
  const report=args.record?readReport():''
  const db=new DatabaseSync(file,{readOnly:!args.record})
  try{
    db.exec('PRAGMA busy_timeout=10000')
    if(args.record)db.exec('BEGIN IMMEDIATE')
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    check(typeof row?.data==='string','claim_first')
    const state:State=JSON.parse(row.data)
    const branch=context(root,phase,base,head,state)
    const existing=state.reviews?.[phase]
    const unresolved=state.reviewBlocks?.[blockKey(phase,base,head)]
    const strict=args.strict || state.parallel || state.reviewStrict
    // Only reuse an accepted review of the very same immutable objects. The live
    // ownership, index, main and worktree checks above are never cached.
    if(args.brief && !args.record && !unresolved && existing?.status==='passed' &&
       (!strict || existing.risk==='strict') &&
       existing.id===scopeId(root,state,phase,branch,base,head,existing.risk)){
      console.log(JSON.stringify({status:'reused',id:existing.id,phase,risk:existing.risk,
        commits:existing.commits,warnings:existing.warnings}))
    }else{
      const scope=describe(root,phase,base,head,branch,state)
      if(args.record){
        const receipt=record(scope,state,report)
        check(context(root,phase,base,head,state)===branch,'scope_changed')
        state.reviews={...state.reviews,[phase]:receipt}
        state.updated=receipt.time
        state.revision++
        db.prepare('UPDATE pilot SET data=? WHERE id=1').run(JSON.stringify(state))
        db.exec('COMMIT')
        console.log(JSON.stringify(args.brief && receipt.status==='passed'
          ?{status:receipt.status,id:receipt.id,warnings:receipt.warnings}:receipt))
        if(receipt.status!=='passed')process.exitCode=3
      }else if(args.brief && !unresolved){
        const {id,risk,topics,signals,independent,files,commits}=scope
        console.log(JSON.stringify({status:'review_required',id,risk,topics,signals,independent,
          files:files.length,commits}))
      }else{
        console.log(JSON.stringify({...scope,previous:existing?.id===scope.id?existing:undefined,
          unresolved}))
      }
    }
  }finally{db.close()}
}catch(error){
  console.log(JSON.stringify({status:'blocked',reason:error instanceof Blocked?error.message:'review_input_or_state'}))
  process.exitCode=2
}
