/** Real installed Chrome/offscreen smoke test. Isolated profile, local fixture, no API requests. */
import {spawn} from 'node:child_process';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..');
if(!process.argv[2])throw Error('Usage: node --experimental-websocket scripts/smoke-local-chrome.mjs /path/to/fixture.webp [expected-score]');
const fixture=resolve(process.argv[2]);
const fixtureMime=extname(fixture).toLowerCase()==='.webp'?'image/webp':extname(fixture).toLowerCase()==='.png'?'image/png':'image/jpeg';
const profile=await mkdtemp(join(tmpdir(),'rensa-install-smoke-'));
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new',...(process.env.RENSA_CPU_ONLY ? ['--disable-gpu'] : []),'--disable-background-networking','--no-first-run','--enable-unsafe-extension-debugging','--remote-debugging-port=0','--user-data-dir='+profile],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,listingTab;
try {
 let lines;
 for(let i=0;i<100;i++){try{lines=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split('\n');break;}catch{await sleep(100);}}
 if(!lines)throw Error('No browser debugger');
 ws=new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 const data = await readFile(fixture);
 const listingHtml = `<!doctype html><main><div data-testid="grid-item" style="width:310px;height:430px"><a href="/items/999999-test"><div><img width="310" height="430" src="https://images1.vinted.net/rensa-local-smoke.webp" data-testid="cover--image--img"></div></a></div></main>`;
 const itemHtml = '<!doctype html><main><img data-testid="item-photo-1--img" src="https://images1.vinted.net/rensa-local-smoke.webp"><button data-testid="item-buy-button">Buy</button></main>';
 const pending=new Map();let next=0;
 ws.onmessage=e=>{
   const m=JSON.parse(e.data);
   if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
   if(m.method==='Fetch.requestPaused'&&m.sessionId===listingTab){
     const url=m.params.request.url;
     const img=url.startsWith('https://images1.vinted.net/');
     const body=img?data:Buffer.from(url.includes('/items/')?itemHtml:listingHtml);
     void call('Fetch.fulfillRequest',{requestId:m.params.requestId,responseCode:200,
       responseHeaders:[{name:'Content-Type',value:img?fixtureMime:'text/html'}],body:body.toString('base64')},listingTab);
   }
 };
 function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));setTimeout(()=>{if(pending.delete(id))reject(Error('Timeout '+method));},45000).unref();});}
 async function evaluate(session,expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},session);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
 async function waitFor(fn, label){
   for(let i=0;i<100;i++){if(await fn())return;await sleep(100);}
   throw Error('Timed out waiting for '+label);
 }
 async function attach(url){
   const target=await call('Target.createTarget',{url});
   return (await call('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
 }
 const loaded=await call('Extensions.loadUnpacked',{path:root+'/extension/.output/chrome-mv3'});const id=loaded.id;
 let worker;
 for(let i=0;i<100;i++){worker=(await call('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.includes(id));if(worker)break;await sleep(100);}
 if(!worker)throw Error('No extension worker '+JSON.stringify(loaded));
 // A newly listed service worker can still be initializing its debugger and extension APIs.
 await sleep(900);
 const sw=(await call('Target.attachToTarget',{targetId:worker.targetId,flatten:true})).sessionId;
 await call('Runtime.enable',{},sw);
 await call('Runtime.runIfWaitingForDebugger',{},sw);
 await evaluate(sw,`(async()=>{await chrome.storage.local.set({rensaSettings:{localModel:'resnet18',modelThreshold:.99,automaticChecks:true,openaiApiKey:'',modelVersion:'gpt-synthid-v1'}});return true;})()`);
 await evaluate(sw,`(async()=>{await chrome.offscreen.createDocument({url:'inference.html',reasons:['WORKERS'],justification:'Local offline inference test'});return true;})()`);
 let inference;
 for(let i=0;i<100;i++){inference=(await call('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/inference.html`);if(inference)break;await sleep(100);}
 if(!inference)throw Error('No offscreen document');
 const page=(await call('Target.attachToTarget',{targetId:inference.targetId,flatten:true})).sessionId;
 const base64=(await readFile(fixture)).toString('base64');
 await evaluate(page, `(() => {
   globalThis.__submissions = 0;
   if (${Boolean(process.env.RENSA_CPU_ONLY)}) {
     Object.defineProperty(navigator, 'gpu', {value: undefined});
   } else if (globalThis.GPUQueue) {
     const originalSubmit = GPUQueue.prototype.submit;
     GPUQueue.prototype.submit = function(commands) {
       globalThis.__submissions++;
       return originalSubmit.call(this, commands);
     };
   }
   return true;
 })()`);
 await evaluate(page,`(()=>{const original=globalThis.fetch.bind(globalThis);globalThis.__imageFetches=0;globalThis.fetch=async(input,init)=>{const u=String(input);if(u.includes('api.openai.com'))throw Error('Unexpected API request');if(u.startsWith('https://images1.vinted.net/')){globalThis.__imageFetches++;const data=Uint8Array.from(atob('${base64}'),c=>c.charCodeAt(0));return new Response(data,{headers:{'Content-Type':'${fixtureMime}'}});}return original(input,init);};return true;})()`);
 await sleep(250);
 const request={type:'RENSA_CHECK_IMAGE',imageUrl:'https://images1.vinted.net/rensa-local-smoke.webp',listingId:'999999',detector:'local',mode:'automatic'};
 const first=await evaluate(page,`chrome.runtime.sendMessage(${JSON.stringify(request)})`);
 const expected=process.argv[3]===undefined?undefined:Number(process.argv[3]);
 assert.equal(first.source,'local');assert.equal(first.verdict,first.score>=.778?'detected':'not_detected');assert.ok(Number.isFinite(first.score));if(expected!==undefined)assert.ok(Math.abs(first.score-expected)<1e-5,JSON.stringify({first,expected}));
 const submissions = await evaluate(page, 'globalThis.__submissions');
 if (process.env.RENSA_EXPECT_GPU) assert.ok(submissions > 0, 'WebGPU did not run');
 if (process.env.RENSA_CPU_ONLY) assert.equal(submissions, 0);
 const saved=await evaluate(sw,`chrome.storage.local.get('rensaSettings')`);assert.equal(saved.rensaSettings.localModel,'feed_224');
 assert.equal(saved.rensaSettings.modelThreshold, .778);
 await evaluate(sw,`chrome.storage.local.get('rensaSettings').then(v=>chrome.storage.local.set({rensaSettings:{...v.rensaSettings,modelThreshold:${first.verdict==='detected'?1:0}}}))`);
 const cached=await evaluate(page,`chrome.runtime.sendMessage(${JSON.stringify(request)})`);
 assert.notEqual(cached.verdict,first.verdict);assert.equal(await evaluate(page,'globalThis.__imageFetches'),1);
 const cutoff=Math.max(.05, Math.min(.778, first.score - .02));
 await evaluate(sw,`chrome.storage.local.set({rensaSettings:{...${JSON.stringify(saved.rensaSettings)},modelThreshold:${cutoff}}})`);
 const popup=await attach(`chrome-extension://${id}/popup.html`);
 await waitFor(()=>evaluate(popup,`document.querySelector('#controls')?.disabled===false`),'popup settings');
 assert.equal(await evaluate(popup,`document.querySelector('#model-row').hidden &&
   !document.querySelector('#api-key, #queue-reviews, #save-thumbnails') && document.querySelector('#automatic').checked`),true);
 listingTab=await attach('about:blank');
 await call('Fetch.enable',{patterns:[{urlPattern:'*'}]},listingTab);
 await call('Page.navigate',{url:'https://www.vinted.se/catalog'},listingTab);
 assert.equal(await evaluate(popup,`document.querySelector('#action').value`),'hide');
 assert.deepEqual(await evaluate(popup,`Array.from(document.querySelector('#action').options, option=>option.value)`),['hide','mark']);
 assert.equal(await evaluate(popup,`document.querySelector('#last-check') === null`),true);
 await waitFor(()=>evaluate(listingTab,`Boolean(document.querySelector('.rensa-hidden'))`),'hidden card by default');
 assert.equal(await evaluate(listingTab,`document.querySelector('.rensa-hidden').getBoundingClientRect().width`),310);
 assert.equal(await evaluate(listingTab,`Boolean(document.querySelector('.rensa-review'))`),false);
 await evaluate(popup,`(()=>{const action=document.querySelector('#action');action.value='mark';action.dispatchEvent(new Event('change'));})()`);
 await waitFor(()=>evaluate(listingTab,`document.querySelector('.rensa-overlay span')?.textContent==='Possible AI'`),'cover badge');
 await call('Page.reload',{},popup);
 await waitFor(()=>evaluate(popup,`document.querySelector('#controls')?.disabled===false && document.querySelector('#action').value==='mark'`),'saved Mark cover choice');
 await evaluate(popup,`(()=>{const scanner=document.querySelector('#automatic');scanner.checked=false;scanner.dispatchEvent(new Event('change'));})()`);
 await waitFor(()=>evaluate(listingTab,`!document.querySelector('.rensa-hidden, .rensa-overlay')`),'scan-off clears markings');
 await call('Page.navigate',{url:'https://www.vinted.se/items/999999-test'},listingTab);
 await waitFor(()=>evaluate(listingTab,`Boolean(document.querySelector('[data-testid="item-buy-button"]'))`),'item fixture');
 await sleep(200);
 assert.equal(await evaluate(listingTab,`Boolean(document.querySelector('.rensa-before-buy, .rensa-review'))`),false);
 await evaluate(sw,`chrome.storage.local.get('rensaSettings').then(v=>chrome.storage.local.set({
   rensaSettings:{...v.rensaSettings,hidePosts:false,showOverlay:false,automaticChecks:true}
 }))`);
 await call('Page.reload',{},popup);
 await waitFor(()=>evaluate(popup,`document.querySelector('#controls')?.disabled===false &&
   document.querySelector('#action').value==='hide' && !document.querySelector('#automatic').checked`),'old Leave as is choice switches Rensa off');
 const size = await evaluate(popup,`({ width:document.body.offsetWidth,height:document.body.offsetHeight })`);
 const screenshot = await call('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,...size,scale:1}},popup);
 await writeFile(join(tmpdir(),'rensa-release-popup.png'),Buffer.from(screenshot.data,'base64'));
 const report={localOnlyPopup:true,contentBadge:true,hidePreservesLayout:true,disableClearsMarks:true,noItemReviewControls:true,installedChrome:true,gpuSubmissions:submissions,model:saved.rensaSettings.localModel,pythonScore:expected,browserScore:first.score,absoluteScoreError:expected===undefined?undefined:Math.abs(first.score-expected),imageFetches:1,settingsMigration:true,cachedThresholdReclassification:true,apiRequests:0};
 await writeFile(join(tmpdir(), 'rensa-dino-smoke.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally {ws?.close();chrome.kill('SIGTERM');await sleep(150);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
