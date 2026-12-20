/** Offline regression checks; no real Vinted/OpenAI requests or credentials. */
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import ts from 'typescript';
import {pairedInputFromRgb} from '../lib/detectors/synthid-preprocess.js';
const root=resolve(import.meta.dirname,'..'),scratch=mkdtempSync(join(tmpdir(),'rensa-local-test-'));
try {
 const python=existsSync(join(root,'../.venv/bin/python'))?join(root,'../.venv/bin/python'):'python3';
 execFileSync(python,['-c',`
import sys,json,numpy as np
from PIL import Image
from pathlib import Path
out=Path(sys.argv[1]);cases=[]
for i,(w,h) in enumerate([(310,430),(193,259),(93,117),(176,176)]):
 rgb=np.random.default_rng(i).integers(0,256,(h,w,3),dtype=np.uint8);rgb.tofile(out/f'{i}.rgb')
 im=Image.fromarray(rgb)
 if min(w,h)<176:
  scale=176/min(w,h);im=im.resize((round(w*scale),round(h*scale)),Image.Resampling.BILINEAR)
 left,top=(im.width-176)//2,(im.height-176)//2
 detail=np.asarray(im.crop((left+8,top+8,left+168,top+168)))
 overview=np.asarray(im.resize((176,176),Image.Resampling.BILINEAR))[8:168,8:168]
 expected=np.ascontiguousarray(np.stack([detail,overview]).transpose(0,3,1,2).reshape(6,160,160),dtype=np.float32)/255
 expected.tofile(out/f'{i}.f32');cases.append([w,h])
(out/'cases.json').write_text(json.dumps(cases))
`,scratch]);
 const cases=JSON.parse(readFileSync(join(scratch,'cases.json')));
 for(let i=0;i<cases.length;i++) {
  const [w,h]=cases[i],raw=readFileSync(join(scratch,`${i}.rgb`)),expected=readFileSync(join(scratch,`${i}.f32`));
  const actual=pairedInputFromRgb(new Uint8Array(raw),w,h);
  assert.deepEqual(Buffer.from(actual.buffer),expected,`Python/JS input parity ${w}x${h}`);
 }
 console.log('PASS: exact Python/JavaScript pixels for native, odd, small and square inputs');
 for(const platform of ['firefox','chrome']) {
  const storage={rensaSettings:{localModel:'openai_trace',modelThreshold:.53,automaticChecks:true,openaiApiKey:'fake-test-only',modelVersion:'openai-trace-mobilenet-v1'}};
  const listeners=[];let engineCalls=0,created=0;const engineModels=[];
  function inference(model){engineCalls++;engineModels.push(model);const score=model==='openai_trace_v2'?.2:.8;return{verdict:score>=storage.rensaSettings.modelThreshold?'detected':'not_detected',score,source:'local'};}
  const browser={storage:{local:{get:async key=>({[key]:storage[key]}),set:async data=>Object.assign(storage,data),remove:async key=>delete storage[key]},onChanged:{addListener(){}}},
   runtime:{getURL:path=>'chrome-extension://test/'+path.replace(/^\//,''),onMessage:{addListener:f=>listeners.push(f)},sendMessage:async message=>{assert.equal(message.type,'RENSA_OFFSCREEN_CHECK_IMAGE');return inference(message.model);}}};
  const chrome=platform==='chrome'?{offscreen:{createDocument:async()=>{created++;}},runtime:{getContexts:async()=>created?[{}]:[]}}:undefined;
  const context=vm.createContext({__RENSA_RESEARCH__:true,console,URL,Map,Set,Promise,Date,Math,Number,Object,JSON,chrome,setTimeout:()=>0,clearTimeout(){},defineBackground:f=>f()});
  const cache=new Map();
  function load(path) {
   path=resolve(path);if(cache.has(path))return cache.get(path);
   if(path.endsWith('.json'))return {default:JSON.parse(readFileSync(path,'utf8'))};
   const exports={};cache.set(path,exports);
   const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
   function require(name) {
    if(name==='wxt/browser')return {browser};
    if(name==='../lib/save-thumbnails')return {registerThumbnailCapture(){}};
    if(name==='../lib/detectors')return {checkImage:async(_url,id,settings)=>{assert.equal(id,'local');return inference(settings.localModel);}};
    let target=resolve(dirname(path),name);if(!target.endsWith('.json'))target+='.ts';return load(target);
   }
   vm.runInContext(`(function(require,exports){${code}\n})`,context,{filename:path})(require,exports);return exports;
  }
  const catalog=load(join(root,'lib/detectors/local-models.ts'));
  const old={localModel:'resnet18',modelThreshold:.99,automaticChecks:true,openaiApiKey:'fake-test-only'};
  const migrated=catalog.normalizeSettings(old,'gpt-synthid-v1');
  assert.equal(migrated.localModel,'feed_224');assert.equal(migrated.modelThreshold,0.778);
  assert.equal(migrated.openaiApiKey,old.openaiApiKey);assert.equal(migrated.automaticChecks,true);
  load(join(root,'entrypoints/background.ts'));
  const request={type:'RENSA_CHECK_IMAGE',imageUrl:'https://images1.vinted.net/test.png',listingId:'42',detector:'local',mode:'automatic'};
  const [first,second]=await Promise.all([listeners[0](request),listeners[0](request)]);
  assert.equal(first.verdict,'detected');assert.equal(second.score,.8);assert.equal(engineCalls,1);
  storage.rensaSettings.modelThreshold=.9;
  const cached=await listeners[0](request);assert.equal(cached.verdict,'not_detected');assert.equal(engineCalls,1);
  storage.rensaSettings.localModel='openai_trace_v2';
  const switched=await listeners[0](request);assert.equal(switched.score,.2);assert.equal(switched.verdict,'not_detected');assert.equal(engineCalls,2);
  const normalized=catalog.normalizeSettings({...storage.rensaSettings},storage.rensaSettings.modelVersion);assert.equal(normalized.localModel,'openai_trace_v2');assert.equal(normalized.modelThreshold,.9);
  storage.rensaSettings.localModel='openai_trace';
  const restored=await listeners[0](request);assert.equal(restored.score,.8);assert.equal(engineCalls,2);assert.deepEqual(engineModels,['openai_trace','openai_trace_v2']);
  const blocked=await listeners[0]({...request,detector:'openai'});assert.equal(blocked.verdict,'unknown');assert.equal(engineCalls,2);
  if(platform==='chrome')assert.equal(created,1);
  console.log('PASS:',platform,'settings migration, request deduplication, cached cutoff changes, model switching/persistence and cache isolation, automatic API prohibition');
 }
} finally {rmSync(scratch,{recursive:true,force:true});}
