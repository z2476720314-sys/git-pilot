/** Preview and apply one CHANGELOG entry, prepare a version, or explicitly tag a verified commit. */
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { readFileSync, writeFileSync, renameSync, unlinkSync, linkSync } from 'node:fs'
import { join } from 'node:path'
import { audit, current, localRefs, sections, versionOf } from './history.mts'
import { Blocked, check, git, hash, managed, noLink, nonce, status, zlist } from './runtime.mts'

const categories = {added:'新增',changed:'变更',fixed:'修复',removed:'移除',deprecated:'弃用',security:'安全'}
function parse(){
  return parseArgs({args:process.argv.slice(4),options:{
    head:{type:'string'},remote:{type:'string'},keep:{type:'string',multiple:true},
    text:{type:'string'},kind:{type:'string'},version:{type:'string'},date:{type:'string'},
    tag:{type:'string'},ticket:{type:'string'},plan:{type:'string'},approved:{type:'boolean'},apply:{type:'boolean'}
  }}).values
}
type Args=ReturnType<typeof parse>

function getLog(file:string) {
  const st=noLink(file)
  if(!st)return ''
  check(st.isFile() && st.nlink===1 && st.size<4*1024*1024,'unsafe_changelog')
  const bytes=readFileSync(file)
  const text=bytes.toString('utf8')
  check(Buffer.from(text).equals(bytes) && !text.includes('\0'),'changelog_encoding')
  return text
}

function updateLog(original:string,action:string,a:Args) {
  const nl=original.includes('\r\n')?'\r\n':'\n'
  const bom=original.startsWith('\uFEFF')?'\uFEFF':''
  let text=original.slice(bom.length).replaceAll('\r\n','\n')||'# 更新记录\n\n## 未发布\n'
  const all=sections(text)
  const pending=all.filter(h=>h.pending)
  check(pending.length<=1,'ambiguous_unreleased')
  if(!pending.length){
    check(action==='note','no_unreleased_section')
    const at=all[0]?.start??text.length
    text=text.slice(0,at).trimEnd()+'\n\n## 未发布\n\n'+text.slice(at)
  }
  const section=sections(text).find(v=>v.pending)!
  const firstLine=text.indexOf('\n',section.start)
  const split=firstLine<0?text.length:firstLine
  const entries=text.slice(split,section.end).trim()
  let replacement=''
  if(action==='note'){
    const msg=a.text?.trim()
    check(a.kind && Object.hasOwn(categories,a.kind) && msg && msg.length<=400 &&
      !/[\r\n\0]|<!--|-->|^\s*#/.test(msg),'invalid_note')
    const category=categories[a.kind as keyof typeof categories]
    const titles=[category,a.kind[0].toUpperCase()+a.kind.slice(1)]
    const bullet='- '+msg
    if(entries.split('\n').some(line=>line.trim()===bullet))return original
    const rows=entries?entries.split('\n'):[]
    const at=rows.findIndex(line=>titles.includes(line.replace(/^###\s+/,'')) && line.startsWith('### '))
    if(at<0) replacement=entries+(entries?'\n\n':'')+'### '+category+'\n\n'+bullet
    else {
      let end=at+1
      while(end<rows.length && !rows[end].startsWith('### '))end++
      rows.splice(end,0,bullet,...(end<rows.length?['']:[]))
      replacement=rows.join('\n')
    }
  }else{
    const ver=a.version && versionOf(a.version)
    check(a.approved && ver && a.date && /^\d{4}-\d\d-\d\d$/.test(a.date) &&
      Number.isFinite(Date.parse(a.date)) && new Date(a.date).toISOString().slice(0,10)===a.date,'confirm_version_and_date')
    check(!all.some(h=>h.version===ver),'duplicate_version')
    check(/^[-*+]\s+\S/m.test(entries) && !entries.includes('{{'),'no_release_notes')
    replacement='## ['+ver+'] - '+a.date+'\n\n'+entries
  }
  const next=text.slice(0,split).trimEnd()+'\n\n'+replacement+'\n'+(section.end<text.length?'\n'+text.slice(section.end):'')
  return bom+next.replaceAll('\n',nl)
}

let attempted=false
function mutate(root:string,action:string,a:Args,head:string,branch:string) {
  const folder=join(root,'.git','git-pilot')
  const registry=join(folder,'state.sqlite3')
  check(noLink(folder)?.isDirectory() && noLink(registry)?.isFile(),'claim_first')
  const db=new DatabaseSync(registry)
  try {
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE')
    const row=db.prepare('SELECT data FROM pilot WHERE id=1').get()
    check(row && typeof row.data==='string','claim_first')
    const s=JSON.parse(row.data)
    check(s.state==='active' && a.ticket && s.holder===hash(a.ticket),'coordinator_only')
    check(s.head===head && s.branch===branch && !s.parallel && !s.options && !s.verify,'coordinate_before_writing')
    check(git(root,'worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).length===1,'check_worktrees')
    check(!git(root,'diff','--cached','--name-only'),'preserve_existing_index')
    for(const marker of ['index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer','BISECT_LOG']){
      check(!noLink(join(root,'.git',marker)),'operation_in_progress')
    }
    const result=plan(root,action,a,head,branch)
    if(attempted){
      s.revision++
      s.updated=Math.floor(Date.now()/1000)
      db.prepare('UPDATE pilot SET data=? WHERE id=1').run(JSON.stringify(s))
    }
    db.exec('COMMIT')
    return result
  }finally{db.close()}
}

function plan(root:string,action:string,a:Args,head:string,branch:string) {
  check(current(root,head,action==='note')===branch,'branch_changed')
  const logs=zlist(git(root,'ls-files','-z')).filter(f=>/^changelog\.md$/i.test(f))
  check(logs.length<=1,'ambiguous_changelog')
  const path=logs[0]??'CHANGELOG.md'
  const file=join(root,path)
  const original=getLog(file)
  check(!logs.length||noLink(file),'missing_tracked_changelog')
  if(action==='tag'){
    const name=a.tag
    const version=name && versionOf(name)
    check(a.approved && name && version && branch==='main','tag_requires_approved_main_version')
    check(!status(root) && logs.length===1,'tag_requires_clean_committed_log')
    git(root,'check-ref-format','refs/tags/'+name)
    const refs=localRefs(root).filter(r=>r.ref.startsWith('refs/tags/') && versionOf(r.name)===version)
    if(refs.length){
      check(refs.length===1 && refs[0].name===name && refs[0].commit===head && refs[0].annotated,'tag_conflict')
      return {status:'unchanged',tag:name,commit:head,object:refs[0].object}
    }
    const headings=sections(original)
    const notes=headings.filter(h=>h.version===version)
    check(notes.length===1 && /^[-*+]\s+\S/m.test(original.slice(notes[0].start,notes[0].end)),'release_notes_required')
    check(headings.find(h=>h.version)===notes[0] &&
      !headings.some(h=>h.pending && /^[-*+]\s+\S/m.test(original.slice(h.start,h.end))),
      'verify_release_boundary')
    const id=hash(JSON.stringify([root,action,head,branch,name,original]))
    if(!a.apply)return {status:'planned',head,branch,tag:name,plan:id}
    check(a.plan===id,'plan_changed')
    const config=git(root,'config','--list','--name-only').split('\n')
    const opts:string[]=[]
    if(!config.includes('user.name')){
      const email=git(root,'config','--get','user.email')
      const handle=email.match(/^(?:\d+\+)?([a-z0-9-]+)@users\.noreply\.github\.com$/i)
      check(handle,'identity_required')
      opts.push('-c','user.name='+handle[1])
    }
    check(current(root,head)===branch && !status(root),'tag_target_changed')
    attempted=true
    git(root,...opts,'tag','-a','-m','Release '+name,'--',name,head)
    const result=localRefs(root).find(r=>r.ref==='refs/tags/'+name)
    check(result?.annotated && result.commit===head,'verify_tag_after_write')
    return {status:'tagged',tag:name,commit:head,object:result.object}
  }
  const next=updateLog(original,action,a)
  if(next===original)return {status:'unchanged',path,head}
  const id=hash(JSON.stringify([root,action,path,head,branch,original,next]))
  if(!a.apply)return {status:'planned',path,head,branch,plan:id,kind:a.kind,version:a.version}
  check(id===a.plan && current(root,head,action==='note')===branch,'plan_changed')
  const st=noLink(file)
  const tmp=join(root,'.git-pilot-note-'+nonce(10)+'.tmp')
  writeFileSync(tmp,next,{flag:'wx',mode:st?.mode??0o600})
  try {
    check(getLog(file)===original,'changelog_changed')
    attempted=true
    if(st)renameSync(tmp,file)
    else linkSync(tmp,file)
    check(readFileSync(file,'utf8')===next,'verify_changelog_after_write')
  }finally{
    if(noLink(tmp)?.isFile())unlinkSync(tmp)
  }
  return {status:'updated',path,head,version:a.version}
}

try{
  const root=managed(process.argv[2]||'')
  const action=process.argv[3]
  const a=parse()
  const branch=current(root,a.head,action==='note')
  const head=a.head!
  check(['audit','note','prepare','tag'].includes(action),'unknown_version_action')
  if(action==='audit'){
    check(!a.apply,'audit_is_read_only')
    const result=audit(root,head,branch,{remote:a.remote,keep:a.keep,checkObjects:true})
    check(current(root,head)===branch,'head_changed')
    console.log(JSON.stringify(result))
    process.exitCode=result.status==='blocked'?2:result.status==='manual_review'?3:0
  }else{
    const result=a.apply?mutate(root,action,a,head,branch):plan(root,action,a,head,branch)
    console.log(JSON.stringify(result))
  }
}catch(e){
  console.log(JSON.stringify({status:attempted?'unconfirmed':'blocked',
    reason:e instanceof Blocked?e.message:'review_version_inputs_or_git_state'}))
  process.exitCode=attempted?3:2
}
