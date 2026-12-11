import {spawn,execFileSync} from 'node:child_process';
import {writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
const w=dirname(dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const packageRoot='/Users/hacker/.local/lib/node_modules/agent-dafeiyu';
const binary=process.argv[2]??join(w,'build/dafeiyu-helper.app/Contents/MacOS/dafeiyu-helper');
const out=join(w,process.argv[3]??'visual');mkdirSync(out,{recursive:true});
const chinese=[...'主人，今天也很认真嘛。先把肩膀放松，再喝一口水；接下来的小麻烦，我们慢慢拆开就好。别急着把自己拧成发条，本女仆就在这里陪着你，一步一步来，最后记得奖励自己一点点悠闲哦。'].slice(0,79).join('')+'！';assert.equal([...chinese].length,80);
const normal=JSON.parse(readFileSync('/Users/hacker/.dafeiyu/layout.json','utf8'));
const report={binary,method:'Real AppKit helper, isolated layout, fixed synthetic text, PID-only window capture; no model or observation',cases:[]};
async function launch(name,layout={}) {
 const lp=join(out,name+'.layout.json');writeFileSync(lp,JSON.stringify({...normal,...layout,bubbleMode:'auto',scale:0.5,bubbleScale:1,reducedMotion:true}));
 const child=spawn(binary,[],{env:{PATH:'/usr/bin:/bin',HOME:'/Users/hacker',DAFEIYU_ASSET_ROOT:packageRoot+'/assets',DAFEIYU_LAYOUT_PATH:lp,DAFEIYU_SOUND_ENABLED:'0',DAFEIYU_REDUCED_MOTION:'1'},stdio:['pipe','pipe','pipe']});
 let output='',error='';child.stdout.on('data',b=>{output+=b});child.stderr.on('data',b=>{error+=b});
 const exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 try {
  const ready=Date.now()+6000;while(!output.includes('"ready"')&&Date.now()<ready&&child.exitCode===null)await wait(30);
  assert.ok(output.includes('"ready"'),'native helper ready');
  return {child,send:(kind,values={})=>child.stdin.write(JSON.stringify({protocolVersion:1,kind,...values})+'\n'),async close(){child.stdin.end();const stopped=await Promise.race([exit,wait(3000).then(()=>null)]);if(!stopped){child.kill('SIGTERM');throw new Error('native fixture failed to close')}assert.equal(stopped.code,0,error)}};
 }catch(e){child.kill('SIGTERM');throw e}
}
async function shot(fixture,name,notes){
 await wait(220);
 const windows=JSON.parse(execFileSync(join(w,'build/window-info'),[String(fixture.child.pid)],{encoding:'utf8'}));assert.equal(windows.length,1,'one pet panel owned by test process');
 const file=join(out,name+'.png');execFileSync('/usr/sbin/screencapture',['-x','-o','-l',String(windows[0].id),file]);
 report.cases.push({name,notes,...windows[0],file});
}
const f=await launch('normal');
try {
 const state=(text,detail='')=>f.send('state',{state:'IDLE',message:text,detail});
 f.send('config',{soundEnabled:false,reducedMotion:true,bubbleScale:1,scale:0.5});
 if(process.argv.includes('--smoke')) { state('短状态');f.send('say',{message:chinese,ttlMs:15000});await shot(f,'installed-confirmation','installed production binary: ordinary SAY with 80 Chinese characters'); } else {
 state('主人，本女仆在这儿呢。');await shot(f,'01-short','short title unchanged');
 state('主人，认真归认真，也别忘了给肩膀放个小假哦。');await shot(f,'02-normal','normal companion-length Chinese, full last character');
 state('短状态');f.send('say',{message:chinese,ttlMs:15000});await shot(f,'03-chinese80','80 Chinese characters via ordinary SAY, ends with ！');
 state('Careful, captain: your shoulders deserve a tiny break before the next adventure!');await shot(f,'04-english','English word wrap');
 state('W'.repeat(79)+'Z');await shot(f,'05-unbroken','80 unbroken letters ending Z');
 state('主人，debugging 再忙，也别忘了给肩膀放个小假哦。','第一行详情\n第二行详情也要完整显示。');f.send('balance',{summary:'本地测试 · 余额页脚'});await shot(f,'06-detail-footer','wrapped title, multiline detail, unchanged footer');
 f.send('tasks',{tasks:[{state:'WORKING',task:'第一项很长的任务名称仍按原有列表方式显示，列表样式不改变'},{state:'THINKING',task:'第二项任务'}]});await shot(f,'07-tasks','incumbent multi-task layout');
 f.send('tasks',{tasks:[]});f.send('balance',{summary:''});f.send('config',{bubbleScale:0.5});state(chinese);await shot(f,'08-small','minimum bubble scale');
 f.send('config',{bubbleScale:3});state(chinese);await shot(f,'09-large','maximum bubble scale');
 }
}finally{await f.close()}
if(!process.argv.includes('--smoke')) {
const top=await launch('top',{petX:550,petY:10000});
try{top.send('config',{bubbleScale:3,soundEnabled:false});top.send('state',{state:'IDLE',message:chinese,detail:''});await shot(top,'10-top','top-of-screen, maximum bubble scale, smallest pet')}finally{await top.close()}
}
report.complete=true;writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({complete:true,windows:report.cases.length,report:join(out,'report.json')}));
