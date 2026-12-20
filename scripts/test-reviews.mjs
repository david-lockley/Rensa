/** End-to-end backend tests using mocked HTTP/downloads. No real API calls. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
const root=resolve(import.meta.dirname,'..'),nativeFetch=globalThis.fetch;
const fakeKey='sk-only-a-fake-unit-test-key';let now=1800000000000,apiCalls=0,imageCalls=0,apiMode='negative',failDownload=false;
class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
const storage={},downloads=[],listeners=[];
class ChromeURL extends URL {}Object.defineProperty(ChromeURL,'createObjectURL',{value:undefined});
const browser={runtime:{onMessage:{addListener:f=>listeners.push(f)}},storage:{local:{get:async key=>({[key]:storage[key]}),set:async values=>Object.assign(storage,values),remove:async key=>delete storage[key]},onChanged:{addListener(){}}},
 downloads:{download:async({url,filename})=>{if(failDownload)throw Error('mock disk error');const bytes=Buffer.from(await(await nativeFetch(url)).arrayBuffer());downloads.push({filename,bytes});return downloads.length;},
 search:async({id})=>downloads[id-1]?[{state:'complete',exists:true}]:[],onChanged:{addListener(){},removeListener(){}}}};
const imageBytes=url=>Buffer.from('test-image-bytes:'+url);
const context=vm.createContext({__RENSA_RESEARCH__:true,console,URL:ChromeURL,Blob,Response,FormData,TextEncoder,Uint8Array,DataView,Map,Set,Promise,Math,Number,Object,JSON,Date:Clock,crypto:webcrypto,btoa,setTimeout,clearTimeout,defineBackground:f=>f(),
 fetch:async(url,init)=>{
  if(String(url).startsWith('https://images1.vinted.net/')){imageCalls++;return new Response(imageBytes(url),{headers:{'Content-Type':'image/png'}});}
  assert.equal(url,'https://api.openai.com/v1/content_provenance_checks');apiCalls++;
  assert.equal(init.method,'POST');assert.equal(init.headers.Authorization,'Bearer '+fakeKey);
  const file=init.body.get('file');assert.ok(file instanceof Blob);assert.ok(Buffer.from(await file.arrayBuffer()).toString().startsWith('test-image-bytes:'));
  if(apiMode==='limited')return new Response(JSON.stringify({error:{code:'rate_limit_exceeded',message:'try again after 3825.355 seconds'}}),{status:429,headers:{'x-request-id':'mock-limit'}});
  if(apiMode==='network')throw new TypeError('mock offline');
  const signals=[{type:'synthid',outcome:apiMode==='positive'?'detected':'not_detected'},{type:'c2pa',outcome:apiMode==='c2pa'?'detected':'not_detected'}];
  return new Response(JSON.stringify({results:signals,debug:fakeKey}),{headers:{'Content-Type':'application/json','x-request-id':'mock-'+apiCalls}});
 }});
const cache=new Map();
function load(path){
 path=resolve(path);if(cache.has(path))return cache.get(path);if(path.endsWith('.json'))return{default:JSON.parse(readFileSync(path,'utf8'))};
 const exports={};cache.set(path,exports);
 const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const require=name=>{
  if(name==='wxt/browser')return{browser};if(name==='../lib/save-thumbnails')return{registerThumbnailCapture(){}};
  let target=resolve(dirname(path),name);if(!target.endsWith('.json'))target+=target.endsWith('/detectors')?'/index.ts':'.ts';return load(target);
 };
 vm.runInContext(`(function(require,exports){${code}\n})`,context,{filename:path})(require,exports);return exports;
}
const api=load(join(root,'lib/detectors/openai.ts'));
const model=JSON.parse(readFileSync(join(root,'lib/detectors/local-models.json'),'utf8')).openai_trace;
const makeReview=(assessment,score)=>({assessment,localPrediction:{model:'openai_trace',version:model.version,score,threshold:.525,imageUrl:'https://images1.vinted.net/1.png'}});
const capture=(assessment,score)=>({listingId:'42',listingUrl:'https://www.vinted.se/items/42',review:makeReview(assessment,score)});
const records=()=>downloads.filter(d=>d.filename.endsWith('.json')).map(d=>JSON.parse(d.bytes));
const result=await api.checkOpenAI('https://images1.vinted.net/1.png',fakeKey,capture('looks_genuine',.93));
assert.equal(apiCalls,1);assert.equal(result.verdict,'not_detected');assert.equal(result.signals.synthid,'not_detected');assert.equal(result.savedFiles.length,2);
assert.equal(records().at(-1).reviews[0].suspectedError,'suspected_false_positive');assert.match(records().at(-1).note,/does not prove genuine/);
const firstBytes=downloads[0].bytes;assert.deepEqual(firstBytes,imageBytes('https://images1.vinted.net/1.png'));
await api.checkOpenAI('https://images1.vinted.net/1.png',fakeKey,capture('looks_ai',.1));
assert.equal(apiCalls,1);assert.equal(records().at(-1).reviews.length,2);assert.equal(records().at(-1).reviews[1].suspectedError,'suspected_false_negative');
const count=downloads.length;await api.checkOpenAI('https://images1.vinted.net/1.png',fakeKey,capture('looks_ai',.1));assert.equal(downloads.length,count);assert.equal(apiCalls,1);
now+=60001;apiMode='positive';const positive=await api.checkOpenAI('https://images1.vinted.net/2.png',fakeKey,capture('looks_ai',.1));assert.equal(apiCalls,2);assert.equal(positive.signals.synthid,'detected');
const spaced=await api.checkOpenAI('https://images1.vinted.net/3.png',fakeKey,capture('looks_genuine',.8));assert.equal(apiCalls,2);assert.equal(spaced.verificationStatus,'pending');assert.ok(spaced.savedFiles.length);
const noKey=await api.checkOpenAI('https://images1.vinted.net/4.png','',capture('looks_genuine',.8));assert.equal(apiCalls,2);assert.equal(noKey.verificationStatus,'pending');assert.ok(noKey.savedFiles.length);
now+=60001;apiMode='c2pa';const c2pa=await api.checkOpenAI('https://images1.vinted.net/5.png',fakeKey,capture('looks_genuine',.8));assert.equal(c2pa.signals.synthid,'not_detected');assert.equal(c2pa.signals.c2pa,'detected');
failDownload=true;const failedSave=await api.checkOpenAI('https://images1.vinted.net/5.png',fakeKey,capture('looks_ai',.1));assert.ok(failedSave.archiveError);assert.equal(failedSave.verdict,'detected');failDownload=false;
const previousCalls=apiCalls;await api.checkOpenAI('https://images1.vinted.net/5.png',fakeKey,capture('looks_ai',.1));assert.equal(apiCalls,previousCalls);
now+=60001;apiMode='limited';
storage.rensaSettings={localModel:'openai_trace',modelThreshold:.525,automaticChecks:false,queueReviews:false,openaiApiKey:fakeKey,modelVersion:'openai-trace-mobilenet-v1'};
load(join(root,'entrypoints/background.ts'));
const message=(number)=>({type:'RENSA_CHECK_IMAGE',detector:'openai',mode:'manual',imageUrl:`https://images1.vinted.net/${number}.png`,listingId:String(number),review:makeReview('looks_ai',.1)});
const limited=await listeners[0](message(6));assert.equal(limited.verificationStatus,'failed');assert.ok(limited.savedFiles.length);assert.ok(limited.retryAfterMs>=3825355);assert.ok(storage.rensaOpenAICooldownUntil>now+3800000);
const limitedCalls=apiCalls;const pending=await listeners[0](message(7));assert.equal(apiCalls,limitedCalls);assert.equal(pending.verificationStatus,'pending');assert.ok(pending.savedFiles.length);
await listeners[0]({...message(8),mode:'automatic'});assert.equal(apiCalls,limitedCalls);
// New/default review mode collects locally even with a valid key and no cooldown.
now+=4000000;storage.rensaOpenAICooldownUntil=0;delete storage.rensaSettings.queueReviews;
const queued=await listeners[0](message(9));assert.equal(apiCalls,limitedCalls);assert.equal(queued.verificationStatus,'pending');assert.ok(queued.savedFiles.length);assert.match(queued.reason,/Queued for background/);
// An explicit Before you buy action still reaches the verifier.
apiMode='positive';const buy=message(10);delete buy.review;const bought=await listeners[0](buy);assert.equal(apiCalls,limitedCalls+1);assert.equal(bought.verdict,'detected');
for(const file of downloads){if(file.filename.endsWith('.json'))assert.ok(!file.bytes.toString().includes(fakeKey));}
console.log('PASS: all verifier outcomes, both suspected error types, exact bytes, separate C2PA/SynthID, shared-byte verification reuse, repeat deduplication, pending captures, pacing, persistent cooldown, queue-only collection, explicit purchase check, no automatic API/retry, save-failure recovery, secret redaction');
console.log('Mock requests:',apiCalls,'(zero real requests); image downloads:',imageCalls,'; saved mock files:',downloads.length);
