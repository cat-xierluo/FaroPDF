#!/usr/bin/env node
/* global getSelection, fetch */
/** #171: separate, fixed synthetic interaction scenario; never a fresh-open measurement. */
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers';
import { mkdir, mkdtemp, readFile, writeFile, rm, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInteractionArgs, verifyGeneratedFixture } from './large-open-fixtures.mjs';
const root = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const { out } = parseInteractionArgs(process.argv.slice(2));
const port = Number(process.env.OPEN_INTERACTION_PORT ?? 4199);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid preview port');
const url = 'http://127.0.0.1:' + port + '/';
async function serverUp() {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
}
if (await serverUp()) throw new Error('preview port occupied');
const report={kind:'interaction-only',freshOpen:'NOT_RUN',native:'NOT_VERIFIED',peakProcessMemoryBytes:'NOT_AVAILABLE',ipc:'NOT_AVAILABLE',switching:{status:'NOT_VERIFIED'},cancellation:{status:'NOT_VERIFIED'}};
const temp = join(root, 'tmp');
await mkdir(temp, { recursive: true });
const info = await lstat(temp);
if (!info.isDirectory() || info.isSymbolicLink() || await realpath(temp) !== temp) throw new Error('invalid owned fixture temp directory');
const owned = await mkdtemp(join(temp, 'reader-open-perf-interact-'));
const checkpoint=()=>writeFile(out,JSON.stringify(report,null,2)+'\n');
let browser,server;
const digest=buf=>createHash('sha256').update(buf).digest('hex');
try {
 const {stdout}=await promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3',[join(root,'scripts/perf/generate-large-synthetic-pdf.py'),'--profile','mixed20','--allow-large'],{env:{...process.env,TMPDIR:owned,TEMP:owned,TMP:owned},timeout:30000,maxBuffer:8192});
 const generated=stdout.trim(), a=await verifyGeneratedFixture(owned,generated,'mixed20');
 const b=join(owned,'smoke-switch.pdf'), marker='FARO SWITCH SMOKE DISTINCT';
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 for(let i=0;i<2;i++){const p=pdf.addPage([595,842]);p.drawRectangle({x:50,y:200,width:495,height:380,color:rgb(.1,.1,.1)});p.drawText(marker+' '+(i+1),{x:50,y:780,size:20,font});}
 const bytes=await pdf.save({useObjectStreams:false}); if (bytes.length > 16384) throw Error('smoke size cap'); await writeFile(b,bytes,{flag:'wx'});
 report.fixtures=[{name:'mixed20.pdf',pages:40,sourceBytes:19223329,sha256:'dbc713b34029acd9c8e83afc0e12993ca757ba64f560f468d475ccdd69cf1071'},{name:'smoke-switch.pdf',pages:2,sourceBytes:bytes.length,sha256:digest(bytes),marker}];
 await checkpoint();
 server=spawn('pnpm',['exec','vite','preview','--config','config/vite.config.ts','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:root,stdio:'ignore'});
 for(let i=0;i<100 && !(await serverUp());i++){ if(server.exitCode!==null)throw Error('preview stopped'); await new Promise(r=>setTimeout(r,100));}
 if (!(await serverUp()) || server.exitCode !== null) throw Error('preview unavailable');
 browser=await chromium.launch();
 const context=await browser.newContext({viewport:{width:1280,height:800},deviceScaleFactor:1});
 const page=await context.newPage();let errors=0;page.on('pageerror',()=>errors++);
 await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByTestId('welcome-file-input').waitFor({state:'attached'});
 const check=async(name,pages,text)=>{
 const result=await page.waitForFunction(({name,pages,text})=>{
 const title=document.querySelector('[data-testid="status-bar-file"]')?.textContent;
 const active=document.querySelector('[role="tab"][aria-selected="true"]');
 const count=document.querySelector('[data-testid="status-bar"]')?.textContent?.match(/(\d+)\s*\/\s*(\d+)/);
 const section=document.querySelector('section.pdf-page[data-page-number="1"]'),canvas=section?.querySelector('canvas'),layer=section?.querySelector('.pdf-text-layer');
 if(title!==name||!active?.textContent?.includes(name)||!count||Number(count[1])!==1||Number(count[2])!==pages||!canvas?.width||!canvas?.height||!layer?.textContent?.replace(/\s+/g,' ').includes(text)||layer.dataset.layoutPending==='true')return false;
 const probe=document.createElement('canvas');probe.width=probe.height=128;const ctx=probe.getContext('2d');ctx.drawImage(canvas,0,0,128,128);const data=ctx.getImageData(0,0,128,128).data;
 if(!Array.from({length:16384},(_,i)=>i*4).some(i=>data[i+3]>0&&Math.min(data[i],data[i+1],data[i+2])<120))return false;
 const span=layer.querySelector('span:not(.markedContent):not([role="img"])');if(!span||!span.getBoundingClientRect().width||getComputedStyle(span).userSelect!=='text')return false;
 const selection=getSelection(),range=document.createRange();range.selectNodeContents(span);selection.removeAllRanges();selection.addRange(range);const selectable=!!selection.toString().trim();selection.removeAllRanges();
 return selectable&&{title,pages,ink:true,textSelection:true,marker:text};
 },{name,pages,text},{timeout:20000});return result.jsonValue();};
 const A=()=>check('mixed20.pdf',40,'FARO PERF SYNTHETIC PAGE 0001'), B=()=>check('smoke-switch.pdf',2,marker);
 await page.getByTestId('welcome-file-input').setInputFiles(a);const a1=await A();
 await page.locator('[data-testid="app-toolbar"] input[type="file"]').setInputFiles(b);const b1=await B();
 await page.getByRole('tab',{name:/mixed20\.pdf/}).click();const a2=await A();
 await page.getByRole('tab',{name:/smoke-switch\.pdf/}).click();const b2=await B();
 await verifyGeneratedFixture(owned,generated,'mixed20'); if(digest(await readFile(b))!==digest(bytes)||errors)throw Error('integrity or page error');
 report.switching={status:'VERIFIED',sequence:[a1,b1,a2,b2],pageErrors:errors};await checkpoint();
 // Real active tab closure first; reopen A while B remains. One actual cancel attempt, no artificial delay/force.
 await page.getByRole('tab',{name:/mixed20\.pdf/}).locator('..').getByRole('button',{name:/关闭 mixed20\.pdf/}).click();
 await B();
 await page.locator('[data-testid="app-toolbar"] input[type="file"]').setInputFiles(a);
 const cancel=page.getByTestId('reader-loading-cancel');
 let cancelStage='loading-visible';
 try{
  await cancel.waitFor({state:'visible',timeout:1000});
  cancelStage='loading-identity';
  const loadingName=await page.getByTestId('reader-loading-file-name').textContent({timeout:1000});
  if(loadingName!=='mixed20.pdf')throw Error('unexpected loading document');
  cancelStage='normal-click';
  await cancel.click({timeout:1000});
  cancelStage='restore-prior-tab';
  const b3=await B();
  if(await page.getByRole('tab',{name:/mixed20\.pdf/}).count())throw Error('cancelled tab remains');
  cancelStage='prior-tab-remains-stable';
  await page.waitForTimeout(1200);const b4=await B();
  if(await page.getByRole('tab',{name:/mixed20\.pdf/}).count())throw Error('cancelled tab reappeared');
  cancelStage='reopen';
  await page.locator('[data-testid="app-toolbar"] input[type="file"]').setInputFiles(a);const a3=await A();
  if(errors)throw Error('page error after cancellation');
  report.cancellation={status:'VERIFIED',loadingName,restored:b3,stableAfter1200Ms:b4,reopened:a3,pageErrors:errors,scope:'browser UI only; native read interruption and worker disposal not observed'};
 }catch(e){report.cancellation={status:'NOT_VERIFIED',stage:cancelStage,reason:e.name==='TimeoutError'?'LOADING_ACTION_WINDOW_NOT_OBSERVED_OR_STABLE_STATE_NOT_REACHED':'EXPECTED_CANCEL_UI_NOT_OBSERVED'};}
 await verifyGeneratedFixture(owned,generated,'mixed20'); if(digest(await readFile(b))!==digest(bytes))throw Error('smoke changed');
 await context.close();await checkpoint();
 if (report.cancellation.status !== 'VERIFIED') process.exitCode=1;
}catch(e){report.failure={name:e.name,reason:'interaction gate incomplete'};await checkpoint();process.exitCode=1;}
finally { try { if(browser)await browser.close(); } finally { if(server)server.kill(); await rm(owned,{recursive:true,force:true}); } }
