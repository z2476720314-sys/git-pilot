/** A/B previews stay outside Git. Code prototypes use disposable detached checkouts. */
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { check, exact, git, hash, noLink, nonce, raw, same, snapshot, splitChanges,
  status, zlist } from './runtime.mts'
import type { Choice, Context, Options, Reply } from './team.mts'

function location(root:string,item:Choice) {
  const path=item.path
  check(path && dirname(path)===dirname(root) && /[\\/]\.git-pilot-option-[0-9a-f]{20}$/.test(path)
    && noLink(path)?.isDirectory() && dirname(realpathSync(path))===dirname(realpathSync(root)),
    'invalid_option_folder')
  return path
}
function preview(p:string) {
  const names:string[]=[], dirs:string[]=[]
  function collect(folder:string, prefix:string) {
    for (const name of readdirSync(folder).sort()) {
      const file=join(folder,name)
      const info=noLink(file)
      if(info?.isDirectory()){
        check(name.toLowerCase()!=='.git','nested_git_directory')
        collect(file,prefix+name+'/')
        dirs.push(file)
      } else names.push(prefix+name)
    }
  }
  collect(p,'')
  return {names,dirs,manifest:snapshot(p,names)}
}
function samePreview(p:string,item:Choice) {
  const view=preview(p)
  check(JSON.stringify(view.manifest)===JSON.stringify(item.manifest??{}),'preserve_preview_changes')
  return view
}
function submitCode(ctx:Context, item:Choice, path:string) {
  const files=ctx.args.file
  check(files?.length && !ctx.args.entry && noLink(join(path,'.git'))?.isFile(),'exact_experiment_files_required')
  for(const f of files) exact(path,f)
  check(same(files,splitChanges(status(path))) && !git(path,'diff','--cached','--name-only'),
    'review_experiment_scope')
  check(!git(path,'branch','--show-current') && git(path,'rev-parse','HEAD')===item.head,'experiment_drift')
  const identity=git(path,'var','GIT_AUTHOR_IDENT')
  const user=identity.match(/<(?:\d+\+)?([a-z0-9-]+)@users\.noreply\.github\.com>/i)
  const opts=user?['-c','user.name='+user[1]]:[]
  ctx.mutated=true
  git(path,'--literal-pathspecs','add','--',...files)
  check(same(zlist(git(path,'diff','--cached','--no-renames','--name-only','-z')),files),'check_candidate_index')
  git(path,'diff','--cached','--check')
  const tree=git(path,'write-tree')
  git(path,...opts,'commit','-m','chore: record isolated Git Pilot candidate')
  const head=git(path,'rev-parse','HEAD')
  check(git(path,'rev-list','--parents','-n','1',head)===head+' '+item.head &&
    git(path,'rev-parse','HEAD^{tree}')===tree && !status(path),'verify_snapshot')
  item.head=head
  item.files=files
}
function pick(ctx:Context, info:Options) {
  const a=ctx.args
  check(!info.choice && !Object.values(info.items).some(j=>j.state==='editing'),
    'candidates_not_ready_or_already_selected')
  check(a['confirmed-by-user'] && !!a['discard-all']!==!!a.label?.length,'user_decision_required')
  if (a['discard-all']) info.choice='(discard)'
  else {
    const label=a.label?.[0]
    check(label && a.label?.length===1 && info.items[label]?.state==='ready' &&
      !Object.values(info.items).some(j=>j.state==='waiting'),'confirm_available_choice')
    for(const item of Object.values(info.items)){
      if (info.mode==='preview' && item.state==='ready') samePreview(location(ctx.root,item),item)
    }
    info.choice=label
  }
  if (!Object.values(info.items).some(i=>i.path)) delete ctx.state.options
  return {status:'selection_recorded',choice:info.choice}
}
function apply(ctx:Context, info:Options) {
  const {root,state:s}=ctx
  check(info.mode==='code' && info.choice && !info.applied && s.branch===s.task,
    'select_first_or_already_applied')
  const item=info.items[info.choice]
  check(item?.state==='ready' && item.head && item.files,'invalid_candidate')
  for(const f of item.files) exact(root,f)
  check(same(zlist(git(root,'diff','--name-only','--no-renames','-z',info.base,item.head)),item.files),
    'candidate_scope_changed')
  const patch=raw(root,['diff','--binary','--full-index','--no-renames','--no-ext-diff','--no-textconv',
    info.base,item.head,'--'])
  raw(root,['apply','--check','--binary','-'],patch)
  ctx.mutated=true
  raw(root,['apply','--binary','-'],patch)
  check(same(splitChanges(status(root)),item.files),'verify_applied_paths')
  info.applied=true
  return {status:'applied_unstaged',files:item.files}
}
function clean(ctx:Context, info:Options, key:string) {
  const item=info.items[key]
  check(ctx.args['confirmed-cleanup'] && info.choice && ['ready','stopped'].includes(item?.state),
    'cleanup_approval_required')
  const path=location(ctx.root,item)
  if(info.mode==='code'){
    check(info.choice!==key || info.applied,'apply_before_cleanup')
    check(noLink(join(path,'.git'))?.isFile() &&
      realpathSync(git(path,'rev-parse','--path-format=absolute','--git-common-dir'))===realpathSync(join(ctx.root,'.git'))
      && !git(path,'status','--porcelain','--ignored','-uall') && !git(path,'branch','--show-current')
      && git(path,'rev-parse','HEAD')===item.head,'preserve_candidate')
    ctx.mutated=true
    git(ctx.root,'worktree','remove',path)
  } else {
    const view=samePreview(path,item)
    ctx.mutated=true
    for(const name of view.names) unlinkSync(exact(path,name))
    for(const dir of view.dirs) rmdirSync(dir)
    rmdirSync(path)
  }
  check(!existsSync(path),'check_option_cleanup')
  info.items[key]={state:'removed'}
  if (!Object.values(info.items).some(i=>i.path)) delete ctx.state.options
  return {status:'option_cleaned'}
}
export function variants(ctx:Context):Reply {
  const {root,state:s,action,args:a}=ctx
  check(!s.parallel,'parallel_round_active')
  if(action==='options-open'){
    check(!s.options && !status(root) && a.base===s.head && a.brief && a.brief.trim() && a.brief.length<=500,
      'need_clean_option_baseline_and_brief')
    check(a.mode==='preview' || (a.mode==='code' && s.branch===s.task),'choose_preview_or_task_branch_code')
    const labels=a.label??['a','b']
    check(labels.length>=2 && new Set(labels).size===labels.length &&
      labels.every(l=>/^[a-z0-9][a-z0-9_-]{0,47}$/.test(l)),'need_distinct_labels')
    s.options={mode:a.mode,base:s.head,id:nonce(10),brief:a.brief,
      items:Object.fromEntries(labels.map(k=>[k,{state:'waiting'}]))}
    return {status:'options_open',round:s.options.id}
  }
  const info=s.options
  check(info,'no_options_round')
  if (!['option-clean','options-keep','option-stop'].includes(action)) {
    check(info.base===s.head && !status(root),'review_primary_drift')
  }
  const items=info.items
  if (action==='option-check' || action==='option-submit') {
    const item=Object.values(items).find(i=>a.ticket && i.holder===hash(a.ticket))
    check(item?.state==='editing','invalid_option_ticket')
    const path=location(root,item)
    if(action==='option-check')return {status:'permitted',path}
    check(a.note?.trim() && a.note.length<=500,'test_note_required')
    if(info.mode==='preview'){
      const view=preview(path)
      check(a.entry && !a.file && view.names.includes(a.entry),'preview_entry_required')
      item.entry=a.entry
      item.manifest=view.manifest
    } else submitCode(ctx,item,path)
    item.note=a.note
    item.state='ready'
    delete item.holder
    return {status:'option_ready'}
  }
  check(info.id===a.round,'round_changed')
  if(action==='options-select')return pick(ctx,info)
  if(action==='options-apply')return apply(ctx,info)
  if(action==='options-keep'){
    check(info.choice && info.mode==='preview','choose_preview_first')
    const paths=Object.values(items).map(j=>j.path).filter(Boolean)
    delete s.options
    return {status:'previews_retained',paths}
  }
  const key=a.label?.[0]
  check(key && a.label?.length===1 && Object.hasOwn(items,key),'unknown_label')
  const item=items[key]
  if(action==='option-clean')return clean(ctx,info,key)
  if(action==='option-stop'){
    check(item.state==='editing' && a['confirmed-stopped'] && Number(a.revision)===s.revision,
      'confirm_stopped_candidate')
    item.state='stopped'
    delete item.holder
    return {status:'option_stopped'}
  }
  check(action==='option-claim' && item.state==='waiting' && !info.choice,'option_not_available')
  const path=join(dirname(root),'.git-pilot-option-'+nonce(10))
  check(!existsSync(path),'option_directory_busy')
  ctx.mutated=true
  if(info.mode==='code'){
    git(root,'worktree','add','--detach',path,info.base)
    check(git(path,'rev-parse','HEAD')===info.base && !git(path,'branch','--show-current'),
      'unconfirmed_experiment')
  } else mkdirSync(path)
  const ticket=nonce()
  Object.assign(item,{state:'editing',path,holder:hash(ticket),head:info.base})
  return {status:'option_claimed',ticket,label:key,path,base:info.base,brief:info.brief}
}
