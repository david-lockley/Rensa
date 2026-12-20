/** Installed content/UI + background + archive smoke test. All remote traffic is mocked. */
import {spawn} from 'node:child_process';
import {readFile,mkdtemp,mkdir,rm,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..');
if(!process.argv[2])throw Error('Usage: node --experimental-websocket scripts/smoke-reviews-chrome.mjs /path/to/positive-fixture.webp');
const fixture=await readFile(resolve(process.argv[2])),base64=fixture.toString('base64');
const modelDefinitions=JSON.parse(await readFile(join(root,'extension/lib/detectors/local-models.json'),'utf8'));
const profile=await mkdtemp(join(tmpdir(),'rensa-review-smoke-')),downloads=join(profile,'downloads');await mkdir(downloads);
await mkdir(join(profile,'Default'));
await writeFile(join(profile,'Default/Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false,directory_upgrade:true},profile:{default_content_setting_values:{automatic_downloads:1}}}));
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--enable-unsafe-extension-debugging','--remote-debugging-port=0','--user-data-dir='+profile],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,tabSession;
const html='<!doctype html><title>Offline Vinted fixture</title><main><div data-testid="grid-item" style="width:310px;height:480px;margin:10px"><a href="/items/999999-test"><div style="width:310px;height:430px;overflow:hidden"><img width="310" height="430" src="https://images1.vinted.net/first.webp" data-testid="cover--image--img"></div><p>Offline test coat</p></a></div></main>';
try {
 let lines;for(let i=0;i<100;i++){try{lines=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split('\n');break;}catch{await sleep(100);}}
 if(!lines)throw Error('No browser debugger');
 ws=new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 const pending=new Map();let next=0;
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
  if(m.method==='Fetch.requestPaused'&&m.sessionId===tabSession){const url=m.params.request.url;const image=url.includes('images1.vinted.net');
   void call('Fetch.fulfillRequest',{requestId:m.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:image?'image/webp':'text/html'}],body:image?base64:Buffer.from(url.includes('/catalog')?html:'').toString('base64')},tabSession).catch(()=>{});
  }};
 function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));setTimeout(()=>{if(pending.delete(id))reject(Error('Timeout '+method));},45000).unref();});}
 async function evaluate(session,expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},session);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
 async function waitFor(fn,label){for(let i=0;i<100;i++){const v=await fn();if(v)return v;await sleep(100);}throw Error('Timeout waiting for '+label);}
 async function click(selector){const p=await evaluate(tabSession,`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);await call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p},tabSession);await call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p},tabSession);}
 // Use isolated profile preferences: a CDP download override discards extension filenames.
 const {id}=await call('Extensions.loadUnpacked',{path:root+'/extension/.output/chrome-mv3-research'});
 const worker=await waitFor(async()=>(await call('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.includes(id)),'worker');
 const sw=(await call('Target.attachToTarget',{targetId:worker.targetId,flatten:true})).sessionId;
 await evaluate(sw,`(async()=>{await chrome.storage.local.set({rensaSettings:{localModel:'openai_trace',modelThreshold:.525,automaticChecks:true,hidePosts:true,showOverlay:true,openaiApiKey:'sk-fake-review-smoke-only',modelVersion:'openai-trace-mobilenet-v1'}});await chrome.offscreen.createDocument({url:'inference.html',reasons:['WORKERS'],justification:'Offline review smoke test'});return true;})()`);
 const inference=await waitFor(async()=>(await call('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/inference.html`),'offscreen');
 const off=(await call('Target.attachToTarget',{targetId:inference.targetId,flatten:true})).sessionId;
 const fetchShim=`(()=>{const original=globalThis.fetch.bind(globalThis);globalThis.__apiCalls=0;globalThis.__imageCalls=0;globalThis.fetch=async(input,init)=>{const u=String(input);if(u.startsWith('https://images1.vinted.net/')){globalThis.__imageCalls++;let b=Uint8Array.from(atob('${base64}'),c=>c.charCodeAt(0));if(u.includes('second'))b=new Uint8Array([...b,1]);if(u.includes('third'))b=new Uint8Array([...b,2]);return new Response(b,{headers:{'Content-Type':'image/webp'}});}if(u.includes('api.openai.com')){globalThis.__apiCalls++;if(globalThis.__apiCalls>1)return new Response(JSON.stringify({error:{code:'rate_limit_exceeded',message:'try again after 3600 seconds'}}),{status:429});return new Response(JSON.stringify({results:[{type:'synthid',outcome:'not_detected'},{type:'c2pa',outcome:'not_detected'}],debug:'sk-fake-review-smoke-only'}),{headers:{'Content-Type':'application/json','x-request-id':'mock-ui'}});}return original(input,init);};return true;})()`;
 await evaluate(sw,fetchShim);await evaluate(off,fetchShim);
 const target=await call('Target.createTarget',{url:'about:blank'});tabSession=(await call('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
 await call('Fetch.enable',{patterns:[{urlPattern:'*'}]},tabSession);
 await call('Page.navigate',{url:'https://www.vinted.se/catalog'},tabSession);
 await waitFor(()=>evaluate(tabSession,`Boolean(document.querySelector('.rensa-hidden .rensa-review-toggle'))`),'hidden listing review button');
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),0);
 await click('.rensa-review-toggle');
 assert.equal(await evaluate(tabSession,`getComputedStyle(document.querySelector('[data-testid="grid-item"]')).visibility`),'visible');
 assert.equal(await evaluate(tabSession,`document.querySelector('.rensa-review-panel').hidden`),false);
 await click('.rensa-review-actions button:first-child');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review-status').textContent.includes('Queued for background')`),'queue-only review');
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),0);
 await evaluate(sw,`(async()=>{const s=(await chrome.storage.local.get('rensaSettings')).rensaSettings;await chrome.storage.local.set({rensaSettings:{...s,queueReviews:false}});return true;})()`);
 await click('.rensa-review-actions button:first-child');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review-status').textContent.includes('Review saved')`),'saved negative review');
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),1);
 assert.equal(await evaluate(tabSession,'location.pathname'),'/catalog');
 await click('.rensa-review-actions button:first-child');await sleep(300);assert.equal(await evaluate(sw,'globalThis.__apiCalls'),1);
 const initialFiles=await readdir(downloads,{recursive:true});assert.equal(initialFiles.filter(f=>f.endsWith('.json')).length,1);
 const first=JSON.parse(await readFile(join(downloads,initialFiles.find(f=>f.endsWith('.json'))),'utf8'));
 assert.ok(initialFiles.some(f=>f.startsWith('Rensa/Reviews/')));
 assert.equal(first.reviews[0].suspectedError,'suspected_false_positive');assert.equal(first.reviews.at(-1).signals.synthid,'not_detected');assert.ok(first.reviews[0].review.localPrediction.score>.9);
 assert.ok(!JSON.stringify(first).includes('sk-fake-review-smoke-only'));
 await call('Page.captureScreenshot',{format:'png'},tabSession).then(r=>writeFile(join(root,'models/fingerprint/openai-trace-mobilenet-v1/review-ui-smoke.png'),Buffer.from(r.data,'base64')));
 async function changeListing(number,file){
  await evaluate(tabSession,`(()=>{document.querySelector('a').href='/items/${number}-test';document.querySelector('img').src='https://images1.vinted.net/${file}.webp';return true;})()`);
  await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review')?.dataset.reviewKey === '${number}:https://images1.vinted.net/${file}.webp'`),'new review control');
  await click('.rensa-review-toggle');
 }
 await evaluate(sw,`chrome.storage.local.set({rensaOpenAINextRequestAt:0})`);
 await changeListing(999998,'second');await click('.rensa-review-actions button:last-child');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review-status').textContent.includes('rate limit')`),'429 review archive');
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),2);
 await changeListing(999997,'third');await click('.rensa-review-actions button:last-child');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review-status').textContent.includes('Saved for later')`),'pending cooldown archive');
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),2);
 const files=await readdir(downloads,{recursive:true});const records=[];for(const f of files.filter(f=>f.endsWith('.json')))records.push(JSON.parse(await readFile(join(downloads,f),'utf8')));
 assert.equal(records.length,3);assert.ok(records.some(r=>r.reviews.some(v=>v.verificationStatus==='pending')));assert.ok(records.some(r=>r.reviews.some(v=>v.verificationStatus==='failed')));
 for(const record of records)assert.ok(!JSON.stringify(record).includes('sk-fake-review-smoke-only'));
 // Exercise the actual popup dropdown while a results page remains open.
 const expectedV2=process.argv[3]===undefined?undefined:Number(process.argv[3]);
 const v1Score=first.reviews[0].review.localPrediction.score;
 const comparisonCutoff=expectedV2===undefined?.99:Math.min(.99,Math.max(.05,Math.round((v1Score+expectedV2)/2*1000)/1000));
 const v1Flag=v1Score>=comparisonCutoff,v2Flag=expectedV2===undefined?true:expectedV2>=comparisonCutoff;
 assert.notEqual(v1Flag,v2Flag,'Choose a fixture with distinguishable model scores');
 await click('.rensa-review-close');
 const popupTarget=await call('Target.createTarget',{url:`chrome-extension://${id}/popup.html`});
 const popup=(await call('Target.attachToTarget',{targetId:popupTarget.targetId,flatten:true})).sessionId;
 await waitFor(()=>evaluate(popup,`document.querySelector('#local-model')?.options.length===${Object.keys(modelDefinitions).length}`),'registered model choices');
 const choices=await evaluate(popup,`Array.from(document.querySelector('#local-model').options,o=>({value:o.value,label:o.textContent}))`);
 assert.deepEqual(choices.map(o=>o.value),Object.keys(modelDefinitions));
 await evaluate(popup,`(()=>{document.querySelector('.settings').open=true;const t=document.querySelector('#threshold');t.value=String(${comparisonCutoff});t.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
 await waitFor(()=>evaluate(sw,`chrome.storage.local.get('rensaSettings').then(v=>v.rensaSettings.modelThreshold===${comparisonCutoff})`),'saved comparison threshold');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('[data-testid="grid-item"]').classList.contains('rensa-hidden')===${v1Flag}`),'v1 result at comparison threshold');
 const selectModel=async(model)=>{
  await evaluate(popup,`(()=>{const s=document.querySelector('#local-model');s.value=${JSON.stringify(model)};s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  await waitFor(()=>evaluate(sw,`chrome.storage.local.get('rensaSettings').then(v=>v.rensaSettings.localModel===${JSON.stringify(model)})`),'saved model selection');
 };
 await selectModel('openai_trace_v2');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('[data-testid="grid-item"]').classList.contains('rensa-hidden')===${v2Flag}`),'live v2 result without refresh');
 const v2=await evaluate(off,`chrome.runtime.sendMessage({type:'RENSA_CHECK_IMAGE',detector:'local',mode:'automatic',imageUrl:'https://images1.vinted.net/third.webp',listingId:'999997'})`);
 assert.ok(Number.isFinite(v2.score));assert.equal(v2.verdict,v2Flag?'detected':'not_detected');
 if(process.argv[3]!==undefined)assert.ok(Math.abs(v2.score-Number(process.argv[3]))<1e-5,'v2 installed-extension/Python parity');
 await call('Page.reload',{},popup);
 await waitFor(()=>evaluate(popup,`document.querySelector('#local-model')?.value==='openai_trace_v2'&&Number(document.querySelector('#threshold')?.value)===${comparisonCutoff}`),'model and threshold persist on popup reopen');
 await click('.rensa-review-toggle');await click('.rensa-review-actions button:last-child');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('.rensa-review-status').textContent.includes('Saved for later')`),'v2 review snapshot saved');
 const latestFiles=await readdir(downloads,{recursive:true});let v2Review;
 for(const file of latestFiles.filter(f=>f.endsWith('.json'))){const record=JSON.parse(await readFile(join(downloads,file),'utf8'));v2Review ||= record.reviews.find(r=>r.review.localPrediction?.model==='openai_trace_v2');}
 assert.ok(v2Review);assert.equal(v2Review.review.localPrediction.version,modelDefinitions.openai_trace_v2.version);assert.ok(Math.abs(v2Review.review.localPrediction.score-v2.score)<1e-6);
 await click('.rensa-review-close');
 await selectModel('openai_trace_v3');
 const v3=await evaluate(off,`chrome.runtime.sendMessage({type:'RENSA_CHECK_IMAGE',detector:'local',mode:'automatic',imageUrl:'https://images1.vinted.net/third.webp',listingId:'999997'})`);
 assert.ok(Number.isFinite(v3.score));
 if(process.argv[4]!==undefined)assert.ok(Math.abs(v3.score-Number(process.argv[4]))<1e-5,'v3 installed-extension/Python parity');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('[data-testid="grid-item"]').classList.contains('rensa-hidden')===${v3.score>=comparisonCutoff}`),'live v3 result without refresh');
 await sleep(150);
 const beforeSwitchBack=await evaluate(off,'globalThis.__imageCalls');
 await selectModel('openai_trace');
 await waitFor(()=>evaluate(tabSession,`document.querySelector('[data-testid="grid-item"]').classList.contains('rensa-hidden')===${v1Flag}`),'live switch back to v1');
 await sleep(150);
 assert.equal(await evaluate(off,'globalThis.__imageCalls'),beforeSwitchBack);
 const reloadedV1=await evaluate(off,`chrome.runtime.sendMessage({type:'RENSA_CHECK_IMAGE',detector:'local',mode:'automatic',imageUrl:'https://images1.vinted.net/uncached-v1.webp',listingId:'999996'})`);
 assert.ok(Math.abs(reloadedV1.score-first.reviews[0].review.localPrediction.score)<1e-6);assert.equal(reloadedV1.verdict,v1Flag?'detected':'not_detected');
 assert.equal(await evaluate(off,'globalThis.__imageCalls'),beforeSwitchBack+1);
 assert.equal(await evaluate(sw,'globalThis.__apiCalls'),2);
 const report={installedChrome:true,realContentUI:true,queueOnlyCollection:true,hiddenCardReview:true,clickDoesNotNavigate:true,recordedModelScore:first.reviews[0].review.localPrediction.score,negativeArchived:true,repeatApiCalls:0,mockedApiCalls:2,realApiCalls:0,rateLimitArchived:true,cooldownReviewPending:true,savedReviewRecords:3,separateSignals:true,keyRedacted:true,modelDropdownChoices:choices,v2BrowserScore:v2.score,v3BrowserScore:v3.score,v2SelectionPersists:true,liveModelSwitch:true,v2ReviewSnapshot:true,switchBackUsesV1Cache:true,reloadedV1Weights:true};
 await writeFile(join(root,'models/fingerprint/model-switch-extension-smoke.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{ws?.close();chrome.kill('SIGTERM');await sleep(150);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
