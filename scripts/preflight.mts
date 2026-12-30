/** Local inspection of the exact commit range. No fetch, push or automatic remediation. */
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, git, raw, managed, noLink, status, zlist, secretPath, Blocked } from './runtime.mts'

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
    head:{type:'string'}, branch:{type:'string'}, base:{type:'string'}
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
  check(commits.length,'no_new_commits')
  type Issue={rule:string,path:string}
  const blocks:Issue[]=[], cautions:Issue[]=[]
  const seen=new Set<string>()
  function mark(list:Issue[],rule:string,path:string) {
    if(!seen.has(rule+'\0'+path))list.push({rule,path})
    seen.add(rule+'\0'+path)
  }
  const block=(rule:string,path:string)=>mark(blocks,rule,path)
  const warn=(rule:string,path:string)=>mark(cautions,rule,path)
  const rootFiles=zlist(git(root,'ls-tree','-z','--name-only',head))
  const readme=rootFiles.find(n=>/^readme(?:\.md|\.rst|\.txt)?$/i.test(n))
  if(!readme) warn('readme_required_for_delivery','README.md')
  if(!rootFiles.includes('.gitignore'))warn('missing_ignore','.gitignore')
  const deltas=raw(root,['diff-tree','--stdin','-r','-m','--root','--no-commit-id','--no-abbrev',
    '--no-renames','--no-ext-diff','--raw','-z'],commits.join('\n')+'\n').toString('utf8')
  const rows=zlist(deltas)
  const objects=new Map<string,string>()
  const paths=new Set<string>()
  for(let i=0;i<rows.length;i+=2){
    const path=rows[i+1]
    const fields=rows[i].split(' ')
    check(fields.length===5 && fields[0].startsWith(':') && path && oid.test(fields[3]),'unexpected_diff_format')
    paths.add(path)
    if(fields[4]==='D') continue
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
        texts(v.slice(v.indexOf('\n\n')+2),name)
      }else if(body.includes(0))warn('binary_manual_review',name)
      else texts(body.toString('utf8'),name)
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
  checkRounds(root)
  check(git(root,'rev-parse','HEAD')===head && git(root,'symbolic-ref','HEAD')==='refs/heads/'+branch &&
    !status(root),'workspace_changed_during_check')
  const result=blocks.length?'blocked':cautions.length?'manual_review':'ready_for_review'
  console.log(JSON.stringify({status:result,branch,head,base:base??null,commits:commits.length,
    changedPaths:paths.size,blobs:objects.size,blockCount:blocks.length,reviewCount:cautions.length,
    blocked:blocks.slice(0,100),review:cautions.slice(0,100)}))
  process.exitCode=blocks.length?2:cautions.length?3:0
}
try{review()}catch(e){
  console.log(JSON.stringify({status:'blocked',reason:e instanceof Blocked?e.message:'review_arguments_or_objects'}))
  process.exitCode=2
}
