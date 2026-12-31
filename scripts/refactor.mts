/** Compare the base and final Git trees, never checkout files or execute repository commands. */
import { posix as path } from 'node:path'
import { check, raw, secretPath, zlist } from './runtime.mts'

type Tree = Map<string, string>
type Report = (rule: string, file: string, line?: number, target?: string) => void
type Manifest = {
  scripts?: Record<string, unknown>, dependencies?: Record<string, string>,
  devDependencies?: Record<string, string>, bin?: string | Record<string, string>,
  main?: string, types?: string, module?: string, exports?: unknown
}
const source = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|cs|php|rb|sh|ps1)$/i
const moduleFile = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i
const doc = /\.(?:md|mdx|rst)$/i
const config = /(?:^|\/)(?:package\.json|\.env\.(?:example|sample|template)|pyproject\.toml|go\.mod|Cargo\.toml|requirements[^/]*\.txt)$|\.(?:ya?ml|toml|ini|jsonc?)$/i
const excluded = /(?:^|\/)(?:vendor|dist|coverage|out|build|target|generated|third_party|\.next)(?:\/|$)|(?:^|\/)(?:CHANGELOG|HISTORY|RELEASE[-_]?NOTES)(?:\.[^/]*)?$|(?:^|\/)(?:package-lock|npm-shrinkwrap)\.json$|\.min\.js$/i
const locks = ['npm-shrinkwrap.json','package-lock.json','pnpm-lock.yaml','yarn.lock','bun.lock','bun.lockb']
const entrypoint = /(^|\/)(?:index|main|entry|cli|app|server|__main__|__init__)\.[^/]+$/
const tests = /(^|\/)(tests?|fixtures|__tests__|examples?)(\/|$)|\.(?:test|spec)\./i
const maxFile = 1024 * 1024
const maxCorpus = 32 * maxFile

export function relevant(name: string) {
  return !secretPath(name) && !excluded.test(name) &&
    (source.test(name) || doc.test(name) || config.test(name))
}

export function treeAt(root: string, revision: string): Tree {
  const tree: Tree = new Map()
  const records = raw(root, ['ls-tree','-rz','--full-tree', revision])
  for (const row of zlist(records.toString('utf8'))) {
    const sep = row.indexOf('\t')
    const [mode,,id] = row.slice(0,sep).split(' ')
    check(sep > 0 && id, 'invalid_tree_record')
    // Keep links and submodules in the path index but never traverse their targets.
    tree.set(row.slice(sep+1), mode.startsWith('100') ? id : '')
  }
  return tree
}

/** Reuse privacy-scan blobs. Read unchanged consumers and prior versions in bounded batches. */
function readMissing(root: string, ids: string[], cache: Map<string,string>) {
  const missing = ids.filter(id=>!cache.has(id))
  if (!missing.length) return
  const sizes = raw(root,['cat-file','--batch-check=%(objectname) %(objectsize)'],
    missing.join('\n')+'\n').toString().trim().split('\n')
  let used = 0
  const wanted: string[] = []
  for (const line of sizes) {
    const [id, size] = line.split(' ')
    check(id && /^\d+$/.test(size),'missing_audit_object')
    if (+size <= maxFile && used + +size <= maxCorpus) {
      used += +size
      wanted.push(id)
    }
  }
  if (!wanted.length) return
  const bytes = raw(root,['cat-file','--batch'],wanted.join('\n')+'\n')
  let offset = 0
  for (const id of wanted) {
    const end = bytes.indexOf(10,offset)
    const [actual,type,len] = bytes.toString('ascii',offset,end).split(' ')
    check(end>=0 && actual===id && type==='blob' && /^\d+$/.test(len) &&
      end+1+(+len)<bytes.length,'incomplete_audit_batch')
    const body = bytes.subarray(end+1,end+1+(+len))
    if (!body.includes(0)) cache.set(id,body.toString('utf8'))
    offset = end+2+(+len)
  }
}

function localTarget(file: string, target: string) {
  if (!target || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(target)) return
  let clean: string
  try { clean = decodeURIComponent(target.split(/[?#]/,1)[0]) } catch { return }
  if (!clean || /[\x00-\x1f\*\x60$<>{}]/.test(clean)) return
  const unix = clean.replaceAll('\\','/')
  const name = path.normalize(unix.startsWith('/') ? unix.slice(1) :
    path.join(path.dirname(file),unix)).replace(/\/$/,'')
  if (name === '..' || name.startsWith('../') || name === '.') return
  return name
}

const exts = ['.ts','.tsx','.mts','.cts','.js','.jsx','.mjs','.cjs','.json','.vue','.svelte']
function resolveModule(tree: Tree, file: string, spec: string) {
  const target = localTarget(file,spec)
  if (!target) return
  const choices = [target]
  if (/\.[cm]?jsx?$/.test(target)) {
    choices.push(target.replace(/js(x?)$/,'ts$1'), target.replace(/\.js$/,'.tsx'))
  } else if (!path.extname(target)) {
    for (const suffix of exts) choices.push(target+suffix, target+'/index'+suffix)
  }
  return choices.find(n=>tree.has(n))
}

interface Index {
  tree: Tree
  packages: Map<string,Manifest>
  imports: Set<string>
  libraries: Map<string, Set<string>>
  env: Set<string>
  routes: Set<string>
  flags: Set<string>
}

function nearest(index: Index, file: string) {
  let dir = path.dirname(file)
  for (;;) {
    const manifest = path.join(dir,'package.json')
    if (index.packages.has(manifest) || dir==='.') return manifest
    dir = path.dirname(dir)
  }
}

function indexTree(tree: Tree, cache: Map<string,string>, warn: Report): Index {
  const index: Index = {tree,packages:new Map(),imports:new Set(),libraries:new Map(),
    env:new Set(),routes:new Set(),flags:new Set()}
  for (const [file,id] of tree) {
    if (path.basename(file)!=='package.json' || !cache.has(id) || !relevant(file)) continue
    try {
      const pkg = JSON.parse(cache.get(id)!)
      if (!pkg || typeof pkg!=='object' || Array.isArray(pkg)) throw new Error()
      index.packages.set(file,pkg)
    } catch { warn('review_package_manifest',file) }
  }
  return index
}

function imports(index: Index, file: string, spec: string, n: number, previous?: Index, block?: Report,
                 warn?: Report, checkMissing=false) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    const key = nearest(index,file)
    const pkg = spec.split('/').slice(0,spec.startsWith('@')?2:1).join('/')
    if (/^(?:@[\w.-]+\/)?[\w.-]+$/.test(pkg)) {
      if (!index.libraries.has(key)) index.libraries.set(key,new Set())
      index.libraries.get(key)!.add(pkg)
    }
    return
  }
  const found = resolveModule(index.tree,file,spec)
  if (found) {
    index.imports.add(found)
    return
  }
  const old = previous && resolveModule(previous.tree,file,spec)
  if (old && block) block('removed_import',file,n,old)
  else if (checkMissing && warn && moduleFile.test(spec)) warn('missing_relative_import',file,n)
}

function pythonTargets(file: string, spec: string) {
  const prefix = spec.match(/^\.+/)?.[0].length ?? 0
  const stem = spec.slice(prefix).replaceAll('.','/')
  const local = path.join(path.dirname(file),'../'.repeat(Math.max(prefix-1,0)),stem)
  return (prefix ? [local] : [local,stem]).flatMap(name=>[name+'.py',name+'/__init__.py'])
}

// Consume quoted examples and comments before considering calls on the same line.
// Literal arguments only. Computed imports are deliberately left for project tooling.
const callTokens = /\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|(?<![\w$.])(?:require|import)\(\s*(['"])([^'"]+)\1\s*\)/g
const deprecatedComment = /^[ \t]*(?:\/\/+|\/\*+|\*|#)[ \t]*@deprecated\b/im
const deprecatedPython = /\bwarnings\.warn\([^)]*\bDeprecationWarning\b/

function codeRefs(index: Index, file: string, text: string, previous?: Index, block?: Report, warn?: Report,
                  full=false) {
  let comment=false
  const lines=text.split(/\r?\n/)
  for (let i=0;i<lines.length;i++) {
    const row=lines[i].trim()
    if (comment || row.startsWith('/*')) {
      comment=!row.includes('*/')
      continue
    }
    if (!row || row.startsWith('//') || row.startsWith('#')) continue
    if (moduleFile.test(file)) {
      let statement=row
      if (/^(?:import|export)\s+(?:type\s+)?(?:[\w$]+,\s*)?\{/.test(row)) {
        for(let next=i+1;next<Math.min(lines.length,i+32) && !/[;'"]/.test(statement);next++)
          statement+=' '+lines[next].trim()
      }
      const fixed = statement.match(/^(?:import|export)\s+(?:[^"'\x60;]*?\bfrom\s*)?["']([^"']+)["']/)
      if (fixed) imports(index,file,fixed[1],i+1,previous,block,warn,full)
      for(const match of row.matchAll(callTokens)){
        if(match[2])imports(index,file,match[2],i+1,previous,warn,warn,full)
      }
    }
    if(file.endsWith('.py')){
      const spec = row.match(/^(?:from\s+([.\w]+)\s+import\b|import\s+([.\w]+))/)
      if(spec){
        const targets=pythonTargets(file,spec[1]??spec[2])
        const current=targets.find(t=>index.tree.has(t))
        const prior=targets.find(t=>previous?.tree.has(t))
        if(current) index.imports.add(current)
        else if(prior && warn) warn('removed_python_import',file,i+1,prior)
      }
    }
    if(tests.test(file)) continue
    for(const m of row.matchAll(/['"](--[a-zA-Z][\w-]+)(?=['" =])/g)) index.flags.add(m[1])
    for(const m of row.matchAll(/(?:\b(?:process|import\.meta)\.env\.|\b(?:process\.env|os\.environ)\[\s*['"]|\b(?:os\.getenv|os\.environ\.get|os\.Getenv)\(\s*['"])([A-Z][A-Z0-9_]*)/g))
      index.env.add(m[1])
    for(const m of row.matchAll(/\b(?:app|router|server|api)\.(get|post|put|patch|delete)\(\s*['"](\/[^"'\s]*)['"]/gi))
      index.routes.add(m[1].toUpperCase()+' '+m[2])
  }
}

function folders(tree: Tree) {
  const names=new Set<string>()
  for(const file of tree.keys()){
    let folder=path.dirname(file)
    while (folder!=='.' && !names.has(folder)) {
      names.add(folder)
      folder=path.dirname(folder)
    }
  }
  return names
}

const fileCommand = /(?:^|["'\x60\s;&|])(?:node|tsx|bun|python3?|py|bash|sh|pwsh)(?:\s+-[\w-]+)*\s+["']?([^\s"'\x60;|&]+\.(?:[cm]?[jt]sx?|py|ps1|sh))(?=$|[\s"'\x60;|&])/gi

// A working path can still be an outdated documented entry point after a script switch.
function declaredEntries(index: Index) {
  const result=new Set<string>()
  for(const [file,pkg] of index.packages){
    const add=(spec:unknown)=>{
      if(typeof spec!=='string')return
      const name=localTarget(file,spec)
      if(name && index.tree.has(name))result.add(name)
    }
    for(const spec of [pkg.main,pkg.types,pkg.module,...(typeof pkg.bin==='string'?[pkg.bin]:Object.values(pkg.bin??{}))])add(spec)
    for(const value of Object.values(pkg.scripts??{})){
      if(typeof value==='string')for(const match of value.matchAll(fileCommand))add(match[1])
    }
  }
  return result
}

function manifestChecks(now:Index,old:Index,full:boolean, warn:Report) {
  for(const [file,pkg] of now.packages) {
    const prev=old.packages.get(file)
    const used=now.libraries.get(file) ?? new Set<string>()
    const before=old.libraries.get(file) ?? new Set<string>()
    const declarations=(p?: Manifest)=>({...p?.dependencies,...p?.devDependencies})
    const deps=declarations(pkg), prior=declarations(prev)
    const fixedNames = new Set(Object.keys(deps).concat(Object.keys(prior)))
    for(const name of fixedNames){
      if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) continue
      if (Object.hasOwn(deps,name) && before.has(name) && !used.has(name))
        warn('dependency_no_longer_used',file,undefined,name)
      else if (Object.hasOwn(prior,name) && !Object.hasOwn(deps,name) && used.has(name))
        warn('removed_dependency_in_use',file,undefined,name)
      else if (full && !used.has(name) && Object.hasOwn(pkg.dependencies??{},name) &&
               !Object.values(pkg.scripts??{}).some(s=>typeof s==='string' && s.includes(name)))
        warn('review_runtime_dependency',file,undefined,name)
    }
    if(prev && [...fixedNames].some(name=>deps[name]!==prior[name] ||
      pkg.dependencies?.[name]!==prev.dependencies?.[name])){
      const files=locks.map(name=>path.join(path.dirname(file),name))
      for(const lock of files)
        if(old.tree.has(lock) && old.tree.get(lock)===now.tree.get(lock)) warn('lockfile_review',lock)
    }
    for(const value of [pkg.main,pkg.module,pkg.types,...(typeof pkg.bin==='string'?[pkg.bin]:Object.values(pkg.bin??{}))]){
      if(typeof value!=='string') continue
      const target=localTarget(file,value)
      if(target && old.tree.has(target) && !now.tree.has(target)) warn('removed_package_entry',file,undefined,target)
    }
    if(prev && ['exports','bin','main','types','module'].some(k=>
      JSON.stringify(pkg[k as keyof Manifest])!==JSON.stringify(prev[k as keyof Manifest]))) {
      warn('public_entry_review',file)
    }
  }
}

export function reviewRefactor(
  root:string, tree:Tree, base:string|undefined, historyPaths:Set<string>, cache:Map<string,string>,
  full:boolean, block:Report, warn:Report,
) {
  const previous=base?treeAt(root,base):new Map<string,string>()
  const changed=new Set([...tree.keys()].filter(f=>tree.get(f)!==previous.get(f)))
  const removed=new Set([...(base?previous.keys():historyPaths)].filter(f=>!tree.has(f)))
  const report={mode:full?'full':'affected',removed:removed.size, inspected:0,skipped:0,baseSkipped:0}
  if(!full && ![...changed,...removed].some(relevant))return report
  const ids=new Set<string>()
  for(const map of [tree,previous]){
    for(const [file,id] of map) if(id && relevant(file)) ids.add(id)
  }
  readMissing(root,[...ids],cache)
  const now=indexTree(tree,cache,warn)
  const old=indexTree(previous,cache,()=>{})
  const presentDirs=folders(tree)
  const priorDirs=folders(previous)
  const duplicates=new Map<string,string>()
  for(const [file,id] of previous){
    if (!relevant(file) || !id) continue
    if (!cache.has(id) && tree.get(file)!==id) {
      report.baseSkipped++
      warn('refactor_base_manual_scan',file)
    } else if(source.test(file) && cache.has(id)) codeRefs(old,file,cache.get(id)!)
  }
  for(const [file,id] of tree){
    if(!relevant(file) || !id) continue
    const body=cache.get(id)
    if(body===undefined){
      report.skipped++
      warn('refactor_manual_scan',file)
      continue
    }
    report.inspected++
    if(source.test(file)){
      codeRefs(now,file,body,old,block,warn,full||changed.has(file))
      if (!tests.test(file)) {
        const retired = (full||changed.has(file)) &&
          (body.match(deprecatedComment) || (file.endsWith('.py') && body.match(deprecatedPython)))
        if(retired)warn('deprecated_marker',file,body.slice(0,retired.index).split('\n').length)
        const twin=duplicates.get(id)
        if (body.trim() && twin && (full||changed.has(file)||changed.has(twin)))
          warn('duplicate_source',file,undefined,twin)
        else if (!twin) duplicates.set(id,file)
      }
    }
    if ((full||changed.has(file)) && /(?:^|[._/-])(?:bak|backup|copy|deprecated|legacy|obsolete|old)(?:[._/-]|$)/i.test(file))
      warn('suspect_legacy_file',file)
  }

  for(const name of old.imports){
    if(tree.has(name) && !now.imports.has(name) && source.test(name) &&
       !entrypoint.test(name) && !tests.test(name)) warn('lost_importers',name)
  }
  if (full) {
    for (const [name,id] of tree) {
      if (!cache.has(id) || !source.test(name) || !relevant(name) || tests.test(name)
          || !/(^|\/)(src|lib|internal)\//.test(name) || entrypoint.test(name)
          || old.imports.has(name) || now.imports.has(name) || /\.d\.[cm]?ts$/.test(name)) continue
      if (moduleFile.test(name) || name.endsWith('.py')) warn('unreferenced_candidate',name)
    }
  }
  manifestChecks(now,old,full,warn)
  const currentEntries=declaredEntries(now)
  const retiredEntries=new Set<string>()
  for(const name of declaredEntries(old)){
    if(tree.has(name) && !currentEntries.has(name)){
      retiredEntries.add(name)
      if(!now.imports.has(name))warn('retired_entry_retained',name)
    }
  }
  for(const [file,id] of tree){
    if(!relevant(file) || !cache.has(id) || !(doc.test(file)||config.test(file)))continue
    const fresh=changed.has(file)||full
    const pkgPath=nearest(now,file)
    const currentScripts=now.packages.get(pkgPath)?.scripts
    const priorScripts=old.packages.get(pkgPath)?.scripts
    const markdown=doc.test(file)
    let fence=''
    const lines=cache.get(id)!.split(/\r?\n/)
    for(let i=0;i<lines.length;i++){
      const line=lines[i], n=i+1
      const marker=markdown && line.match(/^\s*(\x60{3,}|~{3,})/)
      if(marker){
        if(!fence)fence=marker[1]
        else if(marker[1][0]===fence[0] && marker[1].length>=fence.length)fence=''
        continue
      }
      if(markdown && !fence){
        const prose=line.replace(/\x60[^\x60]*\x60/g,'')
        for(const m of prose.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)){
          const dest=localTarget(file,m[1]??m[2])
          if(dest && retiredEntries.has(dest))warn('retired_entry_in_docs',file,n,dest)
          if(!dest || tree.has(dest) || presentDirs.has(dest))continue
          if(removed.has(dest)||priorDirs.has(dest))block('removed_doc_link',file,n,dest)
          else if(fresh)warn('missing_doc_link',file,n)
        }
      }
      const sampleEnv=/\.env\.(?:sample|template|example)$/i.test(file)
      if(sampleEnv){
        const key=line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1]
        if(key && old.env.has(key) && !now.env.has(key))warn('stale_config_key',file,n)
        continue
      }
      if(markdown){
        for(const m of line.matchAll(/(?:^|[\s\x60])(--[a-zA-Z][\w-]*)/g)){
          if(old.flags.has(m[1]) && !now.flags.has(m[1]))warn('retired_cli_option',file,n,m[1])
        }
        for(const m of line.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s\x60?#|)]+)/g)){
          const endpoint=m[1]+' '+m[2]
          if(old.routes.has(endpoint)&&!now.routes.has(endpoint))warn('stale_api_example',file,n)
        }
      }
      if (!(markdown || /(?:^|\/)package\.json$|\.(?:ya?ml)$/i.test(file))) continue
      const startDir=markdown||file.startsWith('.github/')?pkgPath:file
      for(const m of line.matchAll(fileCommand)){
        const dest=localTarget(startDir,m[1])
        if(markdown && dest && retiredEntries.has(dest))warn('retired_entry_in_docs',file,n,dest)
        if(!dest||tree.has(dest)) continue
        if(removed.has(dest))block('removed_command_target',file,n,dest)
        else if(full && !excluded.test(dest))warn('missing_command_target',file,n)
      }
      for(const m of line.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+run\s+([\w:.-]+)/g)){
        const script=m[1]
        if(Object.hasOwn(currentScripts??{},script))continue
        if(Object.hasOwn(priorScripts??{},script))block('removed_script',file,n,script)
        else if(fresh && now.packages.has(pkgPath))warn('missing_script',file,n,script)
      }
    }
  }
  return report
}
