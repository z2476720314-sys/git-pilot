/** Local graph audit, with an optional single targeted, read-only remote query. */
import { isAbsolute } from 'node:path'
import { check, git, raw, zlist } from './runtime.mts'

export const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const tagPattern = /^v?(\d+(?:\.\d+)+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/
export const versionOf = (name: string) => tagPattern.exec(name)?.[1]
export type Section = {start: number, end: number, name: string, pending: boolean, version?: string}

export function sections(text:string): Section[] {
  const items:Section[]=[]
  let fence='', offset=0
  for (const row of text.split('\n')) {
    const marker=row.match(/^\s*(\x60{3,}|~{3,})/)?.[1]
    if(marker && !fence) fence=marker
    else if(marker && marker[0]===fence[0] && marker.length>=fence.length) fence=''
    const heading=!fence && row.match(/^##[ \t]+(?:\[([^\]]+)\]|([^\s]+))/)
    if(heading) {
      if(items.length) items[items.length-1].end=offset
      const name=heading[1]??heading[2]
      items.push({start:offset,end:text.length,name,pending:/^(未发布|unreleased)$/i.test(name),version:versionOf(name)})
    }
    offset+=row.length+1
  }
  return items
}

export function current(root:string, head?:string, allowUnborn=false) {
  const ref=git(root,'symbolic-ref','--quiet','HEAD')
  check(ref.startsWith('refs/heads/'),'named_branch_required')
  if(allowUnborn && head==='unborn'){
    check(ref==='refs/heads/main' && !git(root,'for-each-ref','--format=%(refname)','refs/heads/'),'head_changed')
  } else check(head && oid.test(head) && git(root,'rev-parse','--verify','HEAD^{commit}')===head,'head_changed')
  return ref.slice('refs/heads/'.length)
}

type Ref = { name:string, ref:string, object:string, annotated:boolean, commit:string|null }
export function localRefs(root:string):Ref[] {
  const result=git(root,'for-each-ref','--format=%(refname)%09%(objectname)%09%(objecttype)%09%(*objectname)%09%(*objecttype)',
    'refs/heads/','refs/tags/')
  return result.split('\n').filter(Boolean).map(row=>{
    const [ref,object,kind,peeled,peeledKind]=row.split('\t')
    const name=ref.replace(/^refs\/(?:heads|tags)\//,'')
    const commit=kind==='commit'?object:peeledKind==='commit'?peeled:null
    return {name,ref,object,commit,annotated:kind==='tag'}
  })
}

function remoteSnapshot(root:string, remote:string, refs:Ref[], logged:string[]) {
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(remote),'invalid_remote_name')
  const fetch=git(root,'remote','get-url','--all',remote)
  const push=git(root,'remote','get-url','--push','--all',remote)
  const original=git(root,'config','--get-all','remote.'+remote+'.url')
  const github=/^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/?$/
  const local=isAbsolute(fetch) && !/^[\\/]{2}/.test(fetch)
  check(fetch===push && fetch===original && !/[\r\n]/.test(fetch) && (github.test(fetch)||local),'unsafe_remote')
  const query=new Set(['refs/heads/main',...refs.map(v=>v.ref)])
  for(const version of logged){
    query.add('refs/tags/'+version)
    query.add('refs/tags/v'+version)
  }
  // Only query relevant names. The caller must split large audits deliberately.
  check([...query].reduce((size,v)=>size+v.length+3,0)<27000,'remote_query_too_large')
  const out=git(root,'ls-remote','--refs',remote,...query)
  const result=new Map<string,string>()
  for(const line of out.split('\n').filter(Boolean)){
    const [id,ref]=line.split('\t')
    check(oid.test(id) && ref && !result.has(ref),'unexpected_remote_result')
    if(query.has(ref))result.set(ref,id)
  }
  return result
}

type Finding = {level:'block'|'review',rule:string,name:string}
type Options = {remote?:string,keep?:string[],checkObjects?:boolean}

export function audit(root:string, head:string, branch:string, options:Options={}) {
  check(git(root,'rev-parse','--is-shallow-repository')==='false','incomplete_history')
  const graph=git(root,'rev-list','--parents',head).split('\n')
  const roots:string[]=[], reachable=new Set<string>()
  for(const entry of graph){
    const [id,...parents]=entry.split(' ')
    check(oid.test(id),'invalid_history')
    reachable.add(id)
    if(!parents.length)roots.push(id)
  }
  check(roots.length,'missing_root')
  if(options.checkObjects){
    const objects=git(root,'rev-list','--objects','--missing=print','--no-object-names',head)
    check(!objects.split('\n').some(line=>line.startsWith('?')),'missing_objects')
  }
  const refs=localRefs(root)
  const tip=refs.find(v=>v.ref==='refs/heads/'+branch)
  check(tip?.commit===head,'head_changed')
  const findings:Finding[]=[]
  const warn=(rule:string,name:string)=>findings.push({level:'review',rule,name})
  const block=(rule:string,name:string)=>findings.push({level:'block',rule,name})
  if(roots.length>1)warn('review_multiple_roots',branch)

  const logPath=zlist(git(root,'ls-tree','--name-only','-z',head)).find(f=>/^changelog\.md$/i.test(f))
  let text=''
  if(logPath){
    const object=head+':'+logPath
    check(Number(git(root,'cat-file','-s',object))<=4*1024*1024,'changelog_too_large')
    text=raw(root,['cat-file','blob',object]).toString('utf8')
  }
  const headings=sections(text)
  const versions=headings.flatMap(v=>v.version?[v.version]:[])
  const logged=new Set(versions)
  const pendingSections=headings.filter(v=>v.pending)
  if(pendingSections.length>1)warn('duplicate_unreleased','CHANGELOG.md')
  if(versions.length!==logged.size)warn('duplicate_version','CHANGELOG.md')
  const remote=options.remote?remoteSnapshot(root,options.remote,refs,versions):undefined
  const compare=(ref:Ref)=>{
    if(!remote)return 'not_checked'
    const id=remote.get(ref.ref)
    if(!id)return 'missing'
    return id===ref.object?'same':'different'
  }
  const old=remote?.get(tip.ref)
  let pending:number|null=null
  let target='not_checked'
  if(remote){
    if(!old){
      target='new'
      pending=reachable.size
      if(!logPath && ['main','master'].includes(branch))warn('initial_changelog_review','CHANGELOG.md')
    }
    else if(old===head){target='same'; pending=0}
    else if(reachable.has(old)){
      target='fast_forward'
      pending=Number(git(root,'rev-list','--count',head,'^'+old))
    }else{
      target='not_fast_forward'
      block('check_remote_history',branch)
    }
  }
  const keep=new Set(options.keep??[])
  const branches=refs.filter(v=>v.ref.startsWith('refs/heads/')).map(v=>{
    const contained=!!v.commit && reachable.has(v.commit)
    const preserve=keep.has(v.name)||v.name==='main'||v.name==='master'||v.name.startsWith('release/')
    const state=compare(v)
    if(v.name!==branch && state!=='same'){
      if(!contained)warn('local_branch_only',v.name)
      else if(preserve && remote)warn('preserve_branch_name',v.name)
    }
    keep.delete(v.name)
    return {name:v.name,commit:v.commit,contained,preserve,remote:state}
  })
  for(const name of keep)warn('requested_branch_not_found',name)
  const matched=new Set<string>()
  const tags=refs.filter(v=>v.ref.startsWith('refs/tags/')).map(v=>{
    const contained=!!v.commit && reachable.has(v.commit)
    const version=versionOf(v.name)
    const state=compare(v)
    if(state==='different')block('remote_tag_conflict',v.name)
    if(version){
      if(!contained)warn('tag_outside_target',v.name)
      else {
        if(matched.has(version))warn('ambiguous_version_tags',v.name)
        matched.add(version)
        if(!logged.has(version))warn('tag_without_version',v.name)
        if(state==='missing')warn('version_tag_not_pushed',v.name)
      }
    }
    return {name:v.name,version,commit:v.commit,object:v.object,annotated:v.annotated,
      contained,logged:!!version&&logged.has(version),remote:state}
  })
  for(const v of logged)if(!matched.has(v)){
    const remoteOnly=remote?.has('refs/tags/'+v)||remote?.has('refs/tags/v'+v)
    warn(remoteOnly?'remote_tag_not_local':'version_without_tag',v)
  }
  const pendingNotes=pendingSections.some(h=>/^[-*+]\s+\S/m.test(text.slice(h.start,h.end)))
  const status=findings.some(f=>f.level==='block')?'blocked':findings.length?'manual_review':'ready_for_review'
  return {status,branch,head,roots,totalCommits:reachable.size,objectsChecked:!!options.checkObjects,
    remoteMain:remote?.get('refs/heads/main')??null,
    target,remoteHead:old??null,pending,branches,tags,findings,
    changelog:{path:logPath??null,versions,pendingNotes}}
}
