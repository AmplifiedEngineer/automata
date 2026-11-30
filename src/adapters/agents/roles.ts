import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Config} from '../configuration/schema.ts';
import type {Stages} from '../../application/ports/workflow.ts';

export const skillsRoot=fileURLToPath(new URL('../../../resources/ae/skills/',import.meta.url));
export const roleSkills={
  plan:['plan','research'],implement:['implement','commit'],review:['review'],
  write:['writing-style'],ask:['research']
} satisfies Record<keyof Stages,string[]>;

export function resolveRole(c:Config,project:string,stage:keyof Stages){
  const p=c.projects[project];if(!p)throw Error('Project is no longer configured: '+project);
  const tenant=c.stages?.[stage],specific=p.stages?.[stage];
  return {provider:specific?.provider??tenant?.provider??p.agentProvider??c.agentProvider??'codex',
    instructions:[tenant?.instructions,specific?.instructions].filter(Boolean).join('\n')};
}
export async function roleText(stage:keyof Stages,kind?:string){
  const names=new Set([...roleSkills[stage],'engineering-standards','writing-style']);
  if(stage==='write'&&(kind==='prBody'||kind==='title'))names.add('pull-request');
  const entries=await Promise.all([...names].map(async n=>'## '+n+'\n'+await readFile(join(skillsRoot,n,'SKILL.md'),'utf8')));
  return entries.join('\n\n');
}
