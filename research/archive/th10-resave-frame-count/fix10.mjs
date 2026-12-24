// th10: 複数回保存で水増しされた面ごとのフレーム数を実値へ戻す
import {decodeModernBody} from '../../../packages/replay-parser/dist/games/modern-body.js';
import fs from 'node:fs';
const P1=[0x400,0xaa,0xe1],P2=[0x80,0x3d,0x7a];
function xorEnc(plain,[bs,b0,add]){const n=plain.length,out=plain.slice();let p=0,left=n,base=b0;if(left%bs<(bs>>2))left-=left%bs;left-=n&1;
 while(left>0){if(left<bs)bs=left;let a=p+bs-1,b=p+bs-2;for(let i=0;i<(bs+(bs&1))>>1;i++,p++){out[p]=plain[a]^base;base=(base+add)&255;a-=2}for(let i=0;i<bs>>1;i++,p++){out[p]=plain[b]^base;base=(base+add)&255;b-=2}left-=bs}return out}
function compress(d){const o=[];let cur=0,nb=0;const put=(v,n)=>{for(let i=n-1;i>=0;i--){cur=cur<<1|(v>>i&1);if(++nb===8){o.push(cur);cur=0;nb=0}}};
 const h=new Map(),key=i=>d[i]|d[i+1]<<8|d[i+2]<<16;const add=i=>{if(i+2<d.length){const k=key(i);let a=h.get(k);if(!a)h.set(k,a=[]);a.push(i);if(a.length>64)a.shift()}};
 for(let i=0;i<d.length;){let bl=0,bp=0;if(i+2<d.length)for(const c of h.get(key(i))??[]){if(i-c>0x1fe0||(c&0x1fff)===0x1fff)continue;let l=3;while(l<18&&i+l<d.length&&d[c+l]===d[i+l])l++;if(l>bl){bl=l;bp=c}}
  if(bl>=3){put(0,1);put((bp+1)&0x1fff,13);put(bl-3,4);for(let j=0;j<bl;j++)add(i++)}else{put(1,1);put(d[i],8);add(i++)}}
 put(0,1);put(0,13);put(0,4);while(nb)put(0,1);return Uint8Array.from(o)}
const [src,dst]=process.argv.slice(2);const raw=new Uint8Array(fs.readFileSync(src));
const dec=r=>decodeModernBody(r,{blockSize:P1[0],base:P1[1],add:P1[2]},{blockSize:P2[0],base:P2[1],add:P2[2]});
const body=dec(raw),dv=new DataView(body.buffer,body.byteOffset),orig=body.slice();let o=0x64;const ch=[];
for(let i=0;i<body[0x4c];i++){const f=dv.getUint32(o+4,true),sz=dv.getUint32(o+8,true);let real=Math.round(sz/(6+1/30));if(f%real)throw Error('整数倍でない');dv.setUint32(o+4,real,true);ch.push(`${f}->${real}`);o+=sz+0x1c4}
if(o!==body.length)throw Error('走査が末尾に着地しない');
const c=xorEnc(xorEnc(compress(body),P2),P1);const h=new DataView(raw.buffer,raw.byteOffset);const uo=h.getUint32(12,true),cs=h.getUint32(28,true);
const user=raw.slice(uo),gap=raw.slice(36+cs,uo);const out=new Uint8Array(36+c.length+gap.length+user.length);out.set(raw.slice(0,36));out.set(c,36);out.set(gap,36+c.length);out.set(user,36+c.length+gap.length);
const ov=new DataView(out.buffer);ov.setUint32(12,36+c.length+gap.length,true);ov.setUint32(28,c.length,true);
const back=dec(out);if(Buffer.compare(Buffer.from(back),Buffer.from(body)))throw Error('往復不一致');
let diff=0;for(let i=0;i<body.length;i++)if(body[i]!==orig[i])diff++;
fs.writeFileSync(dst,out);console.log(dst.split('/').pop(),'gap',gap.length,'圧縮',cs,'->',c.length,'本文の差',diff,'B',ch.join(' '));
