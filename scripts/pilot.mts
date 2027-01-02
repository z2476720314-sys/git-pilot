/** Compact local CLI. Delegate each operation once to the existing coordinator. */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

type Result = {
  status:string; branch:string; head:string; changes:number; staged:number; has_remote:boolean
  primary?:string; worktrees?:unknown[]; ticket?:string; tree?:string; nextAction?:string
  coordination:{
    state:string; task?:string; note?:string; needs_review?:boolean; reviewStrict?:boolean
    parallel?:unknown; options?:unknown; verify?:{path:string}
  }
}

function next(r:Result,action:string){
  const c=r.coordination
  if(r.worktrees && r.worktrees.length!==1)return 'inspect_worktrees'
  if(c.state==='paused')return 'resume'
  if(c.state==='done'||c.state==='idle')return r.changes?'check_edits':action==='finish'?'done':'claim'
  if(action==='inspect')return 'verify_owner'
  if(c.verify)return 'verify_only'
  if(r.nextAction==='review_commit')return 'review_commit'
  if(c.parallel||c.options)return 'coordinate'
  if(r.staged)return 'check_index'
  if(r.head==='unborn')return 'baseline'
  if(r.changes)return 'check_diff'
  if(r.status==='started')return 'develop'
  if(r.branch==='main')return action==='integrate'?'verify_main':'check_branch'
  return r.nextAction??'develop'
}

function brief(r:Result,action:string){
  const c=r.coordination
  return {status:r.status,branch:r.branch,head:r.head,staged:r.staged,changes:r.changes,
    primary:r.primary,remote:r.has_remote,state:c.state,task:c.task===r.branch?undefined:c.task,
    ticket:r.ticket,tree:r.tree,strict:c.reviewStrict,verify:c.verify?.path,
    collaboration:c.parallel?'parallel':c.options?'options':undefined,
    note:c.state==='paused'||action==='claim'?c.note||undefined:undefined,
    needsReview:c.needs_review||undefined,next:next(r,action)}
}

const [root,action='inspect',...params]=process.argv.slice(2)
const win=process.platform==='win32'
const tool=fileURLToPath(new URL('./local_git.py',import.meta.url))
const result=spawnSync(win?'py':'python3',[...(win?['-3']:[]),'-B',tool,root??'',action,...params],
  {encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024,env:{...process.env,PYTHONUTF8:'1'}})
try{
  const reply=JSON.parse(result.stdout)
  console.log(JSON.stringify(result.status===0?brief(reply,action):reply))
  process.exitCode=result.status??3
}catch{
  // A missing receipt does not establish whether a write took effect.
  const usage=result.status===2 && !result.stdout && /^usage:/i.test(result.stderr??'')
  const uncertain=!usage && action!=='inspect' && (result.error as NodeJS.ErrnoException|undefined)?.code!=='ENOENT'
  console.log(JSON.stringify({status:uncertain?'unconfirmed':'blocked',
    reason:usage?'check_arguments':'check_local_entry'}))
  process.exitCode=uncertain?3:2
}
