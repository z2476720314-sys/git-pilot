/** Common privacy checks for working files, staged Git trees and committed blobs. */
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Blocked, check, exact, git, managed, localRules, noLink, raw, secretPath, zlist } from './runtime.mts'

const limit=8*1024*1024
const credential=/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{40,}|\bsk-[a-zA-Z0-9_-]{20,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bxox[baprs]-[a-zA-Z0-9-]{20,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|https?:\/\/[^\s/:@]+:[^\s@]+@/i
const personalPath=/(?:\b[a-z]:\/+(?:users|documents and settings)\/+|\/(?:home|Users)\/+)[^\s/\\'"]+/i
const secretAssignment=/(?:^|[^\w])["']?(?:[\w-]+[_-])?(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|secret|authorization)["']?\s*[:=]\s*(?:["']([^"'\r\n]{8,})["']|([a-zA-Z0-9_./+~=-]{8,})(?=\s*[,;\r\n#}]|$))/gim
const safe=/^(?:\$\{?[a-z_]\w*\}?|%[a-z_]\w*%|<[^>]+>|\*{3,}|x{3,}|changeme|dummy|example|none|null|placeholder|redacted|your_[\w-]+|(?:os\.getenv|os\.environ|settings\.|process\.env\.).*)$/i

export function privacyIssue(text:string):string | undefined {
  if(/^\uFEFF?<!-- git-pilot:local-v2 -->/.test(text))return 'local_agent_rules'
  if(credential.test(text))return 'privacy_secret'
  if(personalPath.test(text.replaceAll('\\','/')))return 'privacy_local_path'
  for(const found of text.matchAll(secretAssignment)){
    if(!safe.test((found[1]??found[2]).trim()))return 'privacy_secret'
  }
  for(const email of text.matchAll(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi)){
    if(!/@(?:users\.noreply\.github\.com|example\.(?:org|com|net))$/i.test(email[0]))return 'privacy_email'
  }
}
export function bytesIssue(data:Buffer){
  const encoding=data[0]===255 && data[1]===254?'utf16le':'utf8'
  return privacyIssue(data.toString(encoding))
}

function verify(root:string,mode:string,ref:string,files:string[]){
  check(files.length>0 && ['worktree','tree','commit'].includes(mode),'invalid_scan_mode')
  if(files.some(f=>/^AGENTS\.md$/i.test(f)))check(!localRules(root),'local_agent_rules')
  for(const f of files)check(!secretPath(f),'privacy_path')
  if(mode==='worktree'){
    for(const file of files){
      const p=exact(root,file)
      if(!noLink(p))continue
      check(statSync(p).size<=limit,'privacy_size')
      const reason=bytesIssue(readFileSync(p))
      check(!reason,reason??'privacy_unknown')
    }
    return
  }
  check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref),'invalid_snapshot')
  check(git(root,'cat-file','-t',ref)===mode,'snapshot_type_mismatch')
  if(mode==='commit'){
    const body=raw(root,['cat-file','commit',ref]).toString()
    const reason=privacyIssue(body.slice(body.indexOf('\n\n')+2))
    check(!reason,reason??'privacy_unknown')
  }
  const paths=zlist(git(root,'--literal-pathspecs','ls-tree','-rz','--full-tree',ref,'--',...files))
  const ids=new Set<string>()
  for(const record of paths){
    const tab=record.indexOf('\t')
    const [perm,kind,id]=record.slice(0,tab).split(' ')
    check(files.includes(record.slice(tab+1)) && kind==='blob' && perm.startsWith('100'),'privacy_special_file')
    ids.add(id)
  }
  if(!ids.size)return
  const rows=raw(root,['cat-file','--batch-check=%(objectname) %(objectsize)'],[...ids].join('\n')+'\n')
    .toString().trim().split('\n')
  let queue:string[]=[],total=0
  function scan(){
    const data=raw(root,['cat-file','--batch'],queue.join('\n')+'\n')
    let offset=0
    for(const expected of queue){
      const end=data.indexOf(10,offset)
      const [id,kind,size]=data.toString('ascii',offset,end).split(' ')
      check(end>=0 && id===expected && kind==='blob' && end+1+Number(size)<data.length,'privacy_invalid_object')
      const reason=bytesIssue(data.subarray(end+1,end+1+Number(size)))
      check(!reason,reason??'privacy_unknown')
      offset=end+2+Number(size)
    }
    queue=[]
    total=0
  }
  for(const row of rows){
    const [id,n]=row.split(' ')
    check(ids.delete(id) && Number.isSafeInteger(+n) && +n<=limit,'privacy_size')
    queue.push(id)
    total+=Number(n)
    if(total>=limit || queue.length>=500)scan()
  }
  if(queue.length)scan()
  check(!ids.size,'privacy_missing_object')
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [, ,root,mode,ref,...files]=process.argv
    verify(managed(root),mode,ref,files)
    console.log('checked')
  }catch(e){
    console.log(e instanceof Blocked?e.message:'privacy_scan_failed')
    process.exitCode=2
  }
}
