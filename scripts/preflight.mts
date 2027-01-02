/** Inspect committed objects. Only an explicit --remote enables a read-only ref lookup. */
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, git, raw, managed, localRules, noLink, status, zlist, secretPath, Blocked } from './runtime.mts'
import { relevant, reviewRefactor, treeAt } from './refactor.mts'
import { audit } from './history.mts'
import { bytesIssue, privacyIssue } from './privacy.mts'

function historyPath(rule:string,name:string){
  if(rule.includes('branch') || rule==='check_remote_history') return 'refs/heads/'+name
  if(rule.includes('tag') && !rule.includes('without_tag') && rule!=='remote_tag_not_local')return 'refs/tags/'+name
  return rule==='review_multiple_roots'?'HEAD':'CHANGELOG.md'
}

function checkRounds(root:string) {
  const dir=join(root,'.git','git-pilot')
  const file=join(dir,'state.sqlite3')
  if(!noLink(dir) || !noLink(file))return
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    if(row){
      check(typeof row.data==='string','invalid_registry')
      const state=JSON.parse(row.data)
      check(!state.parallel && !state.options && !state.verify,'finish_local_round_first')
    }
  } finally {db.close()}
}

function review() {
  const root=managed(process.argv[2]||'')
  checkRounds(root)
  check(git(root,'worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).length===1,
    'check_other_worktrees')
  const {values:a}=parseArgs({args:process.argv.slice(3), options:{
    head:{type:'string'}, branch:{type:'string'}, base:{type:'string'}, refactor:{type:'boolean'},
    brief:{type:'boolean'}, remote:{type:'string'}, keep:{type:'string',multiple:true}
  }})
  const {head,base,branch}=a
  const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
  check(head && oid.test(head) && branch && git(root,'symbolic-ref','HEAD')==='refs/heads/'+branch,
    'verify_branch_and_full_head')
  check(git(root,'rev-parse','HEAD')===head && !status(root),'changed_or_dirty_workspace')
  check(git(root,'rev-parse','--is-shallow-repository')==='false','incomplete_history')
  if(base) check(oid.test(base) && git(root,'merge-base',base,head)===base,'base_not_ancestor')
  const refs=base?[head,'^'+base]:[head]
  const commits=git(root,'rev-list',...refs).split('\n').filter(Boolean)
  if(!commits.length){
    // A tag-only publication can still have missing or conflicting refs.
    check(a.remote,'no_new_commits')
    const history=audit(root,head,branch,{remote:a.remote,keep:a.keep,checkObjects:true})
    check(history.target==='same','verify_remote_baseline')
    check(git(root,'rev-parse','HEAD')===head && git(root,'symbolic-ref','HEAD')==='refs/heads/'+branch &&
      !status(root),'workspace_changed_during_check')
    checkRounds(root)
    const issues=history.findings.map(f=>({rule:f.rule,path:historyPath(f.rule,f.name),target:f.name,level:f.level}))
    const blocked=issues.filter(f=>f.level==='block')
    const review=issues.filter(f=>f.level==='review')
    console.log(JSON.stringify({status:history.status,branch,head,base,commits:0,changedPaths:0,blobs:0,
      history:a.brief && !issues.length ? undefined : history,blocked,review,blockCount:blocked.length,reviewCount:review.length}))
    process.exitCode=blocked.length?2:review.length?3:0
    return
  }
  type Issue={rule:string,path:string,line?:number,target?:string}
  const blocks:Issue[]=[], cautions:Issue[]=[]
  const seen=new Set<string>()
  function mark(list:Issue[],rule:string,path:string,line?:number,target?:string) {
    const key=[rule,path,line,target].join('\0')
    if(!seen.has(key))list.push({rule,path,line,target})
    seen.add(key)
  }
  const block=(rule:string,path:string,line?:number,target?:string)=>mark(blocks,rule,path,line,target)
  const warn=(rule:string,path:string,line?:number,target?:string)=>mark(cautions,rule,path,line,target)
  const tree=treeAt(root,head)
  const rootFiles=[...tree.keys()].filter(f=>!f.includes('/'))
  const cache=new Map<string,string>()
  let cachedBytes=0
  let full=!!a.refactor || branch.startsWith('refactor/')
  const readme=rootFiles.find(n=>/^readme(?:\.md|\.rst|\.txt)?$/i.test(n))
  if(!readme) warn('readme_required_for_delivery','README.md')
  if(!rootFiles.includes('.gitignore'))warn('missing_ignore','.gitignore')
  const deltas=raw(root,['diff-tree','--stdin','-r','-m','--root','--no-commit-id','--no-abbrev',
    '--no-renames','--no-ext-diff','--raw','-z'],commits.join('\n')+'\n').toString('utf8')
  const rows=zlist(deltas)
  const localOnly=localRules(root)
  const objects=new Map<string,string>()
  const paths=new Set<string>()
  for(let i=0;i<rows.length;i+=2){
    const path=rows[i+1]
    const fields=rows[i].split(' ')
    check(fields.length===5 && fields[0].startsWith(':') && path && oid.test(fields[3]),'unexpected_diff_format')
    paths.add(path)
    if(fields[4]==='D') continue
    if(localOnly && /^AGENTS\.md$/i.test(path))block('local_agent_rules',path)
    if(secretPath(path))block('private_path',path)
    if(/(^|\/)(dist|build|coverage|target|out|\.cache|\.idea|\.vscode|data|profiles?|uploads?|release|tmp|\.serena|\.claude)(\/|$)|\.(exe|dll|dmg|zip|7z|tgz|sqlite-wal|har|dump|bak|pdb|map)$/i.test(path))
      warn('inspect_generated_or_local_data',path)
    if(/(^|\/)(\.npmrc|\.yarnrc|\.github\/workflows\/.*|.*\.local\..*|.*credentials.*|.*secret.*|.*token.*)$/i.test(path))
      warn('review_configuration',path)
    if(fields[1]==='160000'){warn('review_submodule',path);continue}
    if(fields[1]==='120000')warn('review_link_target',path)
    if(!objects.has(fields[3]))objects.set(fields[3],path)
  }
  const suspicious=/(?:-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|github_pat_[a-zA-Z0-9_]{40,}|gh[pousr]_[a-zA-Z0-9]{30,}|(?:AKIA|ASIA)[A-Z\d]{16}|sk-[a-zA-Z0-9_-]{32,}|https?:\/\/[^\s/:@]+:[^\s@]+@)/i
  const localMachine=/(?:[a-z]:[\\/]+users[\\/]+[^/\s\\]+|\/(?:Users|home)\/[^\s/]+)\//i
  const assignment=/(?:api[_-]?key|(?:client[_-]?)?secret|password|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']?([^\s"'\x60;,#]{8,})/ig
  const texts=(value:string,path:string)=>{
    const issue=privacyIssue(value)
    if(issue)block(issue==='privacy_secret'?'possible_secret':issue,path)
    if(suspicious.test(value))block('possible_secret',path)
    if(localMachine.test(value.replaceAll('\\','/')))warn('machine_path',path)
    for(const m of value.matchAll(assignment)){
      if(!/^(?:\$\{?|process\.env\.|os\.|example|redacted|<|%|your_|x{4,}|placeholder|dummy)/i.test(m[1]))
        warn('review_possible_credential',path)
    }
  }
  const input=commits.concat([...objects.keys()])
  const sizes=raw(root,['cat-file','--batch-check=%(objectname) %(objecttype) %(objectsize)'],input.join('\n')+'\n')
    .toString().trim().split('\n')
  check(sizes.length===input.length,'incomplete_objects')
  let pending:string[]=[],pendingBytes=0
  function flush() {
    if(!pending.length)return
    const data=raw(root,['cat-file','--batch'],pending.join('\n')+'\n')
    let at=0
    for(const id of pending) {
      const end=data.indexOf(10,at)
      check(end>=0,'incomplete_batch')
      const [actual,kind,len]=data.toString('ascii',at,end).split(' ')
      check(actual===id && Number.isSafeInteger(+len) && end+1+(+len)<data.length,'incomplete_batch')
      const body=data.subarray(end+1,end+1+(+len))
      at=end+2+(+len)
      const name=objects.get(id)??'commit/'+id.slice(0,12)
      if(kind==='commit'){
        const v=body.toString()
        const message=v.slice(v.indexOf('\n\n')+2)
        texts(message,name)
        if((base||id===head) && (/^(?:refactor(?:\([^)]+\))?!?:|\w+(?:\([^)]+\))?!:)/.test(message)
            || /^BREAKING[ -]CHANGE:/m.test(message)))
          full=true
      }else if(body.includes(0)){
        const issue=bytesIssue(body)
        if(issue)block(issue,name)
        warn('binary_manual_review',name)
      }
      else {
        const text=body.toString('utf8')
        texts(text,name)
        if(relevant(name) && body.length<=1024*1024 && cachedBytes+body.length<=32*1024*1024){
          cache.set(id,text)
          cachedBytes+=body.length
        }
      }
    }
    pending=[]
    pendingBytes=0
  }
  sizes.forEach((row,i)=>{
    const [id,kind,n]=row.split(' ')
    check(id===input[i] && ['commit','blob'].includes(kind) && Number.isSafeInteger(+n),'unexpected_object')
    const path=objects.get(id)??'commit/'+id.slice(0,12)
    if(+n>100*1024*1024)block('over_github_file_limit',path)
    else if(+n>2*1024*1024)warn('large_object_manual_review',path)
    else {
      pending.push(id)
      pendingBytes+=+n
      if(pendingBytes>=8*1024*1024 || pending.length>=1024)flush()
    }
  })
  flush()
  const refactor=reviewRefactor(root,tree,base,paths,cache,full,block,warn)
  const history=audit(root,head,branch,{remote:a.remote,keep:a.keep,checkObjects:!base})
  if(base && history.target==='new' && history.remoteMain!==base)
    block('verify_remote_baseline',branch)
  if(base && history.remoteHead && history.remoteHead!==base && history.target!=='same')
    block('verify_remote_baseline',branch)
  for(const issue of history.findings){
    const report=issue.level==='block'?block:warn
    report(issue.rule,historyPath(issue.rule,issue.name),undefined,issue.name)
  }
  checkRounds(root)
  check(git(root,'rev-parse','HEAD')===head && git(root,'symbolic-ref','HEAD')==='refs/heads/'+branch &&
    !status(root),'workspace_changed_during_check')
  const result=blocks.length?'blocked':cautions.length?'manual_review':'ready_for_review'
  console.log(JSON.stringify({status:result,branch,head,base:base??null,commits:commits.length,
    changedPaths:paths.size,blobs:objects.size,refactor,history:a.brief && !blocks.length && !cautions.length ? undefined : history,blockCount:blocks.length,reviewCount:cautions.length,
    blocked:blocks.slice(0,100),review:cautions.slice(0,100)}))
  process.exitCode=blocks.length?2:cautions.length?3:0
}
try{review()}catch(e){
  console.log(JSON.stringify({status:'blocked',reason:e instanceof Blocked?e.message:'review_arguments_or_objects'}))
  process.exitCode=2
}
