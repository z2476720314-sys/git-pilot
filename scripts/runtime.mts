/** Shared local Git and path checks. No network or shell interpolation. */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, openSync, closeSync, readSync } from 'node:fs'
import { resolve, join, isAbsolute, dirname, basename } from 'node:path'

export class Blocked extends Error {}
export function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Blocked(code)
}
export const nonce = (bytes = 20) => randomBytes(bytes).toString('hex')
export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export const gitEnv: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' }

export function raw(root: string, args: string[], input?: Buffer | string): Buffer {
  const res = spawnSync('git', ['-C', root, ...args], {
    input, windowsHide: true, env: gitEnv, timeout: 90000, maxBuffer: 64 * 1024 * 1024
  })
  check(res.status === 0 && !res.error, 'git_command_failed')
  return res.stdout
}
export const git = (root: string, ...args: string[]) => raw(root, args).toString('utf8').replace(/\r?\n$/, '')
export const zlist = (s: string) => s.split('\0').filter(Boolean)
export const splitChanges = (s: string) => zlist(s).map(row => row.slice(3))
export const status = (root: string) => git(root,'status','--porcelain=v1','-z','--no-renames','-uall')
export const same = (a: string[], b: string[]) =>
  a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x))
export function noLink(path: string) {
  const stat = lstatSync(path, {throwIfNoEntry:false})
  check(!stat?.isSymbolicLink(), 'linked_path')
  return stat
}
// New checkouts opt in locally. The original tracked marker remains readable.
export function localRules(root:string) {
  const folder=join(root,'.git','git-pilot')
  const marker=join(folder,'managed')
  if(!noLink(folder))return false
  const file=noLink(marker)
  if(!file)return false
  check(file.isFile() && file.size<64 && readFileSync(marker,'utf8').trim()==='git-pilot:local-v2',
    'invalid_local_marker')
  return true
}

export function managed(path: string) {
  check(isAbsolute(path) && !path.split(/[\\/]/).includes('..'), 'absolute_project_path_required')
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_CONFIG_PARAMETERS']) {
    check(!(key in process.env),'git_environment_override')
  }
  const r = resolve(path)
  for (let p = r; dirname(p) !== p; p = dirname(p)) noLink(p)
  check(noLink(join(r,'.git'))?.isDirectory(), 'primary_only')
  for (const rel of ['.gitignore','.gitattributes']) {
    check(noLink(join(r,rel))?.isFile(), 'unmanaged_repository')
  }
  if(!localRules(r)){
    const rules=join(r,'AGENTS.md')
    check(noLink(rules)?.isFile(),'unmanaged_repository')
    const marker=readFileSync(rules,'utf8').split(/\r?\n/,1)[0].trim()
    check(['<!-- git-pilot:v1 -->','<!-- new-project-git:v1 -->'].includes(marker),'unmanaged_repository')
  }
  check(realpathSync(git(r,'rev-parse','--show-toplevel')) === realpathSync(r) &&
    realpathSync(git(r,'rev-parse','--path-format=absolute','--git-common-dir')) === realpathSync(join(r,'.git')),
    'wrong_git_root')
  return r
}
export const secretPath = (name: string) => {
  const file = basename(name).toLowerCase()
  if (/^\.env($|\.)/.test(file)) return !['.env.example','.env.template','.env.sample'].includes(file)
  return /(^|\/)(\.git|\.codex_backup|\.ssh|\.aws|\.azure|\.kube|\.venv|venv|secrets|browser-profiles?|backups|node_modules|__pycache__|logs|caches?|cookies|sessions|user-data-dir)(\/|$)/i.test(name)
    || /^(credentials(?:\.json)?|secrets\.json|cookies\.json|session\.json|subscription\.json|id_rsa|id_dsa|id_ed25519|\.pypirc|\.npmrc|\.netrc)$|\.(key|pem|pfx|p12|sqlite3?|db|log|bak|backup|cache|swp|tmp|local)$/i.test(file)
}
export const canonical = (s: string) => s.normalize('NFC').toLowerCase()
export function exact(root: string, name: string): string {
  check(name && !/[\x00-\x1f\\:*?"<>|~]/.test(name) && !secretPath(name),'invalid_or_private_path')
  let p = root
  const parts = name.split('/')
  for (const [i, part] of parts.entries()) {
    check(part && !/[. ]$/.test(part) && !/^(aux|prn|con|nul|com\d|lpt\d)(\..*)?$/i.test(part),
      'invalid_relative_path')
    p = join(p, part)
    const stat = noLink(p)
    if (!stat) continue
    if (i < parts.length - 1) {
      check(stat.isDirectory() && !existsSync(join(p,'.git')),'directory_or_nested_repo')
    } else check(stat.isFile() && stat.nlink === 1, 'ordinary_file_required')
  }
  return p
}
export function fingerprint(file: string) {
  const h = createHash('sha256')
  const fd = openSync(file,'r')
  try {
    const buffer = Buffer.alloc(128 * 1024)
    let size = 0
    while ((size = readSync(fd,buffer,0,buffer.length,null)) > 0) h.update(buffer.subarray(0,size))
    return h.digest('hex')
  } finally { closeSync(fd) }
}
export function snapshot(root: string, names: string[]) {
  return Object.fromEntries(names.map(name => {
    const p = exact(root,name)
    return [name, existsSync(p) ? fingerprint(p) : null]
  }))
}
