const embed = `
@group(0) @binding(0) var<storage, read> image: array<f32>;
@group(0) @binding(1) var<storage, read> weights: array<vec4f>;
@group(0) @binding(2) var<storage, read> bias: array<f32>;
@group(0) @binding(3) var<storage, read> positions: array<f32>;
@group(0) @binding(4) var<storage, read_write> tokens: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let tileIndex = id.y;
  let channel = id.x;
  let base = (tileIndex / 16u * 224u + tileIndex % 16u) * 14u;
  let means = vec3f(0.485, 0.456, 0.406);
  let deviations = vec3f(0.229, 0.224, 0.225);
  var sum = vec4f(0);
  for(var c=0u; c<3u; c++) {
    for(var k=0u; k<49u; k++) {
      var values: vec4f;
      for(var j=0u; j<4u; j++) {
        let p = k * 4u + j;
        values[j] = image[base + c*50176u + p/14u*224u + p%14u];
      }
      sum += ((values - means[c]) / deviations[c]) * weights[channel*147u+c*49u+k];
    }
  }
  let offset = tileIndex * 384u + channel;
  tokens[offset+384u] = dot(sum,vec4f(1)) + bias[channel] + positions[offset];
}`;

const normalize = `
@group(0) @binding(0) var<storage, read> tokens: array<vec4f>;
@group(0) @binding(1) var<storage, read> gamma: array<vec4f>;
@group(0) @binding(2) var<storage, read> beta: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> output: array<vec4f>;
var<workgroup> stats: array<vec2f,128>;
@compute @workgroup_size(128)
fn main(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u) {
  let index = group.x*96u + lane;
  var value = vec4f(0);
  if(lane<96u) { value = tokens[index]; }
  stats[lane] = vec2f(dot(value,vec4f(1)),dot(value,value));
  for(var stride=64u; stride>0u; stride/=2u) {
    workgroupBarrier();
    if(lane<stride) { stats[lane] += stats[lane+stride]; }
  }
  workgroupBarrier();
  if(lane<96u) {
    let mean = stats[0].x / 384.0;
    let inv = inverseSqrt(max(0.0, stats[0].y / 384.0 - mean*mean) + 1e-6);
    output[index] = (value - mean)*inv*gamma[lane]+beta[lane];
  }
}`;

const ranges = `
@group(0) @binding(0) var<storage, read> inputData: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> limits: array<vec2f>;
var<workgroup> bounds: array<vec2f,128>;
@compute @workgroup_size(128)
fn main(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u) {
  var lo = vec4f(0);
  var hi = vec4f(0);
  for(var i=group.x*128u+lane; i<arrayLength(&inputData); i+=16384u) {
    lo = min(lo,inputData[i]);
    hi = max(hi,inputData[i]);
  }
  bounds[lane] = vec2f(-min(min(lo.x,lo.y),min(lo.z,lo.w)),max(max(hi.x,hi.y),max(hi.z,hi.w)));
  for(var stride=64u; stride>0u; stride/=2u) {
    workgroupBarrier();
    if(lane<stride) { bounds[lane] = max(bounds[lane],bounds[lane+stride]); }
  }
  workgroupBarrier();
  if(lane==0u) { limits[group.x] = bounds[0]; }
}`;

const scale = `
@group(0) @binding(0) var<storage, read> limits: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> factor: array<f32>;
@compute @workgroup_size(1)
fn main() {
  var bounds = vec2f(0);
  for(var i=0u; i<128u; i++) { bounds=max(bounds,limits[i]); }
  factor[0] = max(1e-20,(bounds.x+bounds.y)/255.0);
}`;

const quantize = `
@group(0) @binding(0) var<storage, read> inputData: array<vec4f>;
@group(0) @binding(1) var<storage, read> factor: array<f32>;
@group(0) @binding(2) var<storage, read_write> output: array<vec4f>;
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if(id.x<arrayLength(&inputData)) { output[id.x]=round(inputData[id.x]/factor[0]); }
}`;

function dense(inputs, outputs, residual, gelu) {
  return `
@group(0) @binding(0) var<storage, read> inputs: array<vec4f>;
@group(0) @binding(1) var<storage, read> weights: array<vec4f>;
@group(0) @binding(2) var<storage, read> bias: array<vec4f>;
@group(0) @binding(3) var<storage, read> scales: array<vec4f>;
@group(0) @binding(4) var<storage, read> factor: array<f32>;
@group(0) @binding(5) var<storage, read_write> output: array<vec4f>;
${residual ? '@group(0) @binding(6) var<storage, read> gain: array<vec4f>;' : ''}
const width = ${inputs/4}u;
const columns = ${outputs/4}u;
fn activate(value:vec4f) -> vec4f {
  let x=abs(value)*0.70710678118;
  let t=1.0/(1.0+0.3275911*x);
  let polynomial=(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t;
  return 0.5*value*(1.0+sign(value)*(1.0-polynomial*exp(-x*x)));
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let col = id.x;
  let row = id.y*4u;
  if(row>=257u) { return; }
  var sums = mat4x4f();
  for(var k=0u; k<width; k++) {
    let start = k*4u*columns+col;
    let tile = mat4x4f(weights[start], weights[start+columns], weights[start+columns*2u], weights[start+columns*3u]);
    let offset = row*width+k;
    sums += tile * mat4x4f(inputs[offset],inputs[offset+width],inputs[offset+width*2u],inputs[offset+width*3u]);
  }
  for(var j=0u; j<4u; j++) {
    if(row+j<257u) {
      let index = (row+j)*columns+col;
      let value = sums[j]*(factor[0]*scales[col])+bias[col];
      output[index] = ${residual ? 'output[index]+value*gain[col]' : gelu ? 'activate(value)' : 'value'};
    }
  }
}`;
}

const attention = `
@group(0) @binding(0) var<storage, read> qkv: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> result: array<f32>;
var<workgroup> logits: array<f32,257>;
var<workgroup> partial: array<f32,64>;
@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u) {
  let query = group.x*288u + group.y*16u;
  var top: f32 = -1e30;
  for(var key=lane; key<257u; key+=64u) {
    var score = 0.0;
    for(var k=0u; k<16u; k++) {
      score += dot(qkv[query+k],qkv[key*288u+96u+group.y*16u+k]);
    }
    logits[key] = score*0.125;
    top = max(top,logits[key]);
  }
  partial[lane]=top;
  for(var stride=32u; stride>0u; stride/=2u) {
    workgroupBarrier();
    if(lane<stride) { partial[lane] = max(partial[lane],partial[lane+stride]); }
  }
  workgroupBarrier();
  var total = 0.0;
  let peak=partial[0];
  workgroupBarrier();
  for(var key=lane; key<257u; key+=64u) {
    logits[key] = exp(logits[key]-peak);
    total += logits[key];
  }
  partial[lane]=total;
  for(var stride=32u; stride>0u; stride/=2u) {
    workgroupBarrier();
    if(lane<stride) { partial[lane] += partial[lane+stride]; }
  }
  workgroupBarrier();
  var weighted = 0.0;
  for(var key=0u; key<257u; key++) {
    weighted += logits[key]*qkv[key*288u+192u+group.y*16u+lane/4u][lane%4u];
  }
  result[group.x*384u+group.y*64u+lane] = weighted/partial[0];
}`;

const pool = `
@group(0) @binding(0) var<storage, read> tokens: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> features: array<vec4f>;
@compute @workgroup_size(32)
fn main(@builtin(global_invocation_id) id: vec3u) {
  var sum = vec4f(0);
  for(var i=1u; i<257u; i++) { sum+=tokens[i*96u+id.x]; }
  features[id.x]=sum/256.0;
}`;

export async function createGpuModel(bytes, layout) {
  const adapter = await navigator.gpu?.requestAdapter({powerPreference:'low-power'});
  if (!adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) throw Error('Hardware adapter unavailable');
  const device = await adapter.requestDevice();
  let failed = false;
  device.lost.then(() => { failed = true; });
  device.addEventListener('uncapturederror', () => { failed = true; });
  const storage = GPUBufferUsage.STORAGE;
  function buffer(size, usage=storage) {
    return device.createBuffer({size,usage});
  }
  function weight(name, packed=false) {
    const [offset,length] = layout.entries[name];
    const data = packed ? Float32Array.from(new Int8Array(bytes,offset,length)) : new Uint8Array(bytes,offset,length);
    const target = buffer(data.byteLength,storage|GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(target,0,data);
    return target;
  }
  const input = buffer(3*224*224*4,storage|GPUBufferUsage.COPY_DST);
  const tokens = buffer(257*384*4,storage|GPUBufferUsage.COPY_DST);
  const [offset,length] = layout.entries.cls;
  const classToken=bytes.slice(offset,offset+length);
  const workspace = size=>buffer(size*257*4);
  const norm = workspace(384), attended = workspace(384), hidden = workspace(1536), qkv = workspace(1152);
  const limits = buffer(128*8), factor=buffer(4), quantized=buffer(260*1536*4);
  const download=buffer(1152*4,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
  const readouts=[];
  const pipelines=new Map();
  const steps=[];
  function dispatch(code,resources,x,y=1) {
    if(!pipelines.has(code)) {
      const module=device.createShaderModule({code});
      pipelines.set(code,device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}}));
    }
    const pipeline=pipelines.get(code);
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:resources.map((resource,binding)=>({binding,resource:{buffer:resource}}))});
    steps.push({pipeline,group,x,y});
  }
  function normalizeTokens(prefix) {
    dispatch(normalize,[tokens,weight(prefix+'.weight'),weight(prefix+'.bias'),norm],257);
  }
  function linear(prefix,source,target,dimension,gain,gelu=false) {
    const width=source.size/(257*4);
    dispatch(ranges,[source,limits],128);
    dispatch(scale,[limits,factor],1);
    dispatch(quantize,[source,factor,quantized],Math.ceil(257*width/512));
    const bindings=[quantized,weight(prefix+'.weight',true),weight(prefix+'.bias'),weight(prefix+'.scale'),factor,target];
    if(gain) bindings.push(weight(gain));
    dispatch(dense(width,dimension,!!gain,gelu),bindings,dimension/32,9);
  }
  try {
    device.pushErrorScope('validation');
    dispatch(embed,[input,weight('embed.weight'),weight('embed.bias'),weight('positions'),tokens],6,256);
    for(let index=0;index<12;index++) {
      const prefix='blocks.'+index+'.';
      normalizeTokens(prefix+'norm1');
      linear(prefix+'qkv',norm,qkv,1152);
      dispatch(attention,[qkv,attended],257,6);
      linear(prefix+'proj',attended,tokens,384,prefix+'ls1');
      normalizeTokens(prefix+'norm2');
      linear(prefix+'fc1',norm,hidden,1536,null,true);
      linear(prefix+'fc2',hidden,tokens,384,prefix+'ls2');
      if([7,9,11].includes(index)) {
        normalizeTokens('norm');
        const result=buffer(384*4,storage|GPUBufferUsage.COPY_SRC);
        dispatch(pool,[norm,result],3);
        readouts.push(result);
      }
    }
    const error=await device.popErrorScope();
    if(error) throw Error(error.message);
  } catch(error) {
    device.destroy();
    throw error;
  }
  function floats(name) {
    const [offset,length]=layout.entries[name];
    return new Float32Array(bytes.slice(offset,offset+length));
  }
  const center=floats('center'), std=floats('scale'), coef=floats('coef'), bias=floats('bias')[0];
  return {
    release:()=>device.destroy(),
    async predict(pixels) {
      if (failed) throw Error("GPU device unavailable");
      device.queue.writeBuffer(tokens,0,classToken);
      device.queue.writeBuffer(input,0,pixels);
      const encoder=device.createCommandEncoder();
      const pass=encoder.beginComputePass();
      for(const {pipeline,group,x,y} of steps) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,group);
        pass.dispatchWorkgroups(x,y);
      }
      pass.end();
      readouts.forEach((result,index)=>encoder.copyBufferToBuffer(result,0,download,index*384*4,384*4));
      device.queue.submit([encoder.finish()]);
      await download.mapAsync(GPUMapMode.READ);
      const features=new Float32Array(download.getMappedRange());
      let margin=bias;
      let magnitude=0;
      for(let index=0;index<features.length;index++) {
        magnitude+=Math.abs(features[index]);
        const value=(features[index]-center[index])/std[index];
        margin+=Math.max(-4,Math.min(4,value))*coef[index];
      }
      download.unmap();
      if(failed || !magnitude || !Number.isFinite(margin)) throw Error('Invalid GPU inference');
      return margin*5;
    }
  };
}
