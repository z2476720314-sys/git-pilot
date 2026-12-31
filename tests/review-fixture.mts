/** Synthetic attestations exclusively for temporary test repositories. */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { equal, ok } from 'node:assert/strict'
import { resolve, relative, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'

const tool=fileURLToPath(new URL('../scripts/review.mts',import.meta.url))
export function recordReview(root:string,auth:string[],phase:'commit'|'merge'|'push',
                             base:string,head:string,role='author',severity?:string, reviewer?:string, reuse?:string, expectedFailure=false, author?:string){
  const rel=relative(resolve(tmpdir()),resolve(root))
  ok(!isAbsolute(rel) && /^pilot-(?:publish|versions|regression)-[^/\\]+[/\\](?:app|sample|repo)$/.test(rel))
  const coverage=Object.fromEntries(['correctness','coverage','failures','compatibility','security','performance','architecture']
    .map(k=>[k,'Synthetic receipt for isolated '+k+' fixture']))
  const args=[tool,root,'--phase',phase,'--base',base,'--head',head,...auth]
  const env={...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}
  const plan=spawnSync(process.execPath,args,{cwd:root,env,encoding:'utf8',timeout:30000,windowsHide:true})
  equal(plan.status,0,plan.stdout+plan.stderr)
  const scopeId=reuse??JSON.parse(plan.stdout).id
  const input=JSON.stringify({scopeId,author,reviewer:reviewer??(role==='author'?'fixture-author':'fixture-other'),role,verdict:'pass',coverage,
    findings:severity?[{severity,path:'auth.ts',summary:'simulated review finding'}]:[]})
  const res=spawnSync(process.execPath,[...args,'--record'],
    {encoding:'utf8',input,cwd:root,timeout:30000,windowsHide:true,
      env:{...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}})
  if(expectedFailure){equal(res.status,2,res.stdout);return JSON.parse(res.stdout)}
  ok(res.status===0||res.status===3,res.stdout+res.stderr)
  const out=JSON.parse(res.stdout)
  if(!severity && !reviewer && (role==='independent'||phase!=='merge'))equal(out.status,'passed')
  return out
}
