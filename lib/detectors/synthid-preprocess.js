const PRECISION = 2 ** 22;
const SCALE = Math.fround(1 / 255);

function kernel(x, kind) {
  x = Math.abs(x);
  if (kind === 'bilinear') return Math.max(0, 1-x);
  if (kind === 'lanczos') {
    if (x === 0) return 1;
    if (x >= 3) return 0;
    const p = Math.PI * x;
    return Math.sin(p) / p * Math.sin(p / 3) / (p / 3);
  }
  if (x < 1) return ((1.5 * x - 2.5) * x) * x + 1;
  if (x < 2) return ((-0.5 * x + 2.5) * x - 4) * x + 2;
  return 0;
}

function coefficients(input, output, kind) {
  const scale = input / output;
  const filterScale = Math.max(scale, 1);
  const support = (kind === 'lanczos' ? 3 : kind === 'bilinear' ? 1 : 2) * filterScale;
  return Array.from({ length: output }, (_, index) => {
    const center = (index + .5) * scale;
    const start = Math.max(Math.trunc(center - support + .5), 0);
    const end = Math.min(Math.trunc(center + support + .5), input);
    const raw = Array.from({ length: end-start }, (_, offset) => kernel((start+offset-center+.5)/filterScale, kind));
    const sum = raw.reduce((a,b) => a+b, 0);
    return { start, weights: raw.map(w => Math.trunc((w < 0 ? -.5 : .5) + w / sum * PRECISION)) };
  });
}

const clip = value => Math.min(255, Math.max(0, Math.floor((value+PRECISION/2)/PRECISION)));

function resize(rgb, width, height, outW, outH, kind) {
  if (width === outW && height === outH) return rgb;
  // Pillow 13 performs the vertical pass first when its reduction exceeds twice
  // the horizontal reduction. Integer intermediate rounding makes order matter.
  if (height-outH > 0 && height-outH > (width-outW)*2) {
    const transposed=new Uint8Array(rgb.length);
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) for(let c=0;c<3;c++)
      transposed[(x*height+y)*3+c]=rgb[(y*width+x)*3+c];
    const resized=resize(transposed,height,width,outH,outW,kind);
    const result=new Uint8Array(outW*outH*3);
    for(let y=0;y<outH;y++) for(let x=0;x<outW;x++) for(let c=0;c<3;c++)
      result[(y*outW+x)*3+c]=resized[(x*outH+y)*3+c];
    return result;
  }
  const xWeights = coefficients(width, outW, kind);
  const yWeights = coefficients(height, outH, kind);
  const horizontal = new Uint8Array(outW*height*3);
  for (let y=0; y<height; y++) {
    for (let x=0; x<outW; x++) {
      const {start,weights} = xWeights[x];
      for (let channel=0; channel<3; channel++) {
        let sum=0;
        for (let i=0; i<weights.length; i++) sum += rgb[(y*width+start+i)*3+channel]*weights[i];
        horizontal[(y*outW+x)*3+channel] = clip(sum);
      }
    }
  }
  const result = new Uint8Array(outW*outH*3);
  for (let y=0; y<outH; y++) {
    const {start,weights} = yWeights[y];
    for (let x=0; x<outW; x++) {
      for (let channel=0; channel<3; channel++) {
        let sum=0;
        for (let i=0; i<weights.length; i++) sum += horizontal[((start+i)*outW+x)*3+channel]*weights[i];
        result[(y*outW+x)*3+channel] = clip(sum);
      }
    }
  }
  return result;
}

function pythonRound(value) {
  const floor = Math.floor(value);
  return value-floor === .5 ? floor+(floor%2) : Math.round(value);
}

export async function synthidInput(blob) {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas unavailable');
  let width=bitmap.width, height=bitmap.height;
  context.drawImage(bitmap,0,0); bitmap.close();
  const rgba=context.getImageData(0,0,width,height).data;
  let rgb=new Uint8Array(width*height*3);
  for(let i=0;i<width*height;i++) rgb.set(rgba.subarray(i*4,i*4+3),i*3);
  const scale=640/Math.min(width,height);
  const outW=Math.floor(width*scale),outH=Math.floor(height*scale);
  rgb=resize(rgb,width,height,outW,outH,'bilinear');
  width=outW;height=outH;
  const left=pythonRound((width-512)/2),top=pythonRound((height-512)/2);
  const pixels=new Float32Array(3*512*512),mean=[.485,.456,.406],std=[.229,.224,.225];
  for(let y=0;y<512;y++) for(let x=0;x<512;x++) for(let c=0;c<3;c++) {
    const value=Math.fround(Math.fround(rgb[((top+y)*width+left+x)*3+c]/255)-Math.fround(mean[c]));
    pixels[c*512*512+y*512+x]=Math.fround(value/Math.fround(std[c]));
  }
  return pixels;
}

/** Exact training contract: native detail and bilinear overview, 176 then centre 160. */
export function pairedInputFromRgb(rgb, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 || rgb.length!==width*height*3) throw new Error('Invalid image dimensions');
  const tile=176,patch=160,offset=8;
  if (Math.min(width,height)<tile) {
    const scale=tile/Math.min(width,height),w=pythonRound(width*scale),h=pythonRound(height*scale);
    rgb=resize(rgb,width,height,w,h,'bilinear');width=w;height=h;
  }
  const overview=resize(rgb,width,height,tile,tile,'bilinear');
  const left=Math.floor((width-tile)/2)+offset,top=Math.floor((height-tile)/2)+offset;
  const result=new Float32Array(6*patch*patch);
  for(let y=0;y<patch;y++) for(let x=0;x<patch;x++) for(let c=0;c<3;c++) {
    result[c*patch*patch+y*patch+x]=rgb[((top+y)*width+left+x)*3+c]/255;
    result[(3+c)*patch*patch+y*patch+x]=overview[((offset+y)*tile+offset+x)*3+c]/255;
  }
  return result;
}
async function decodeInput(blob, prepare) {
  const bitmap=await createImageBitmap(blob,{colorSpaceConversion:'none'});
  try {
    const width=bitmap.width,height=bitmap.height;
    if (width*height>30_000_000) throw new Error('Image dimensions exceed the local limit');
    const canvas=new OffscreenCanvas(width,height),context=canvas.getContext('2d',{willReadFrequently:true});
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(bitmap,0,0);
    const rgba=context.getImageData(0,0,width,height).data,rgb=new Uint8Array(width*height*3);
    for(let i=0;i<width*height;i++) {rgb[i*3]=rgba[i*4];rgb[i*3+1]=rgba[i*4+1];rgb[i*3+2]=rgba[i*4+2];}
    return prepare(rgb,width,height);
  } finally {bitmap.close();}
}

export function pairedInput(blob) {
  return decodeInput(blob, pairedInputFromRgb);
}

export function overviewInput(blob, side) {
  return decodeInput(blob, (rgb, width, height) => {
    const small = resize(rgb, width, height, side, side, 'bicubic');
    const area = side * side;
    const pixels = new Float32Array(3 * area);
    for (let index = 0; index < area; index++) {
      for (let channel = 0; channel < 3; channel++) {
        pixels[channel * area + index] = small[index * 3 + channel] / 255;
      }
    }
    return pixels;
  });
}
