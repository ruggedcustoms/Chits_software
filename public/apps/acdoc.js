/* Member account copy (Form VII ledger) as PDF and Excel, built from one plain model.
 * The office (office.html: acModel -> acPdf / acXlsx) and the member app (member.html) both use this file,
 * so a member's download is the same document the office downloads. Needs window.PDFLib for the PDF. */
(function(){'use strict';
const f2=v=>Number(+v||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const num=v=>+v||0;
function crc32(u){let t=crc32.t;if(!t){t=crc32.t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}}let r=0xFFFFFFFF;for(let i=0;i<u.length;i++)r=t[(r^u[i])&255]^(r>>>8);return(r^0xFFFFFFFF)>>>0}
function zipStore(files){const enc=new TextEncoder(),parts=[],cd=[];let off=0;
 files.forEach(f=>{const nm=enc.encode(f.name),d=typeof f.data==='string'?enc.encode(f.data):f.data,crc=crc32(d),h=new DataView(new ArrayBuffer(30));
  h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,d.length,true);h.setUint32(22,d.length,true);h.setUint16(26,nm.length,true);
  parts.push(new Uint8Array(h.buffer),nm,d);
  const c=new DataView(new ArrayBuffer(46));c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x0800,true);c.setUint16(14,0x21,true);c.setUint32(16,crc,true);c.setUint32(20,d.length,true);c.setUint32(24,d.length,true);c.setUint16(28,nm.length,true);c.setUint32(42,off,true);
  cd.push(new Uint8Array(c.buffer),nm);off+=30+nm.length+d.length});
 const cl=cd.reduce((s,x)=>s+x.length,0),e=new DataView(new ArrayBuffer(22));e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,cl,true);e.setUint32(16,off,true);
 return new Blob([...parts,...cd,new Uint8Array(e.buffer)])}
const X=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
const HDR='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
function colL(i){let s='';i++;while(i>0){const m=(i-1)%26;s=String.fromCharCode(65+m)+s;i=Math.floor((i-1)/26)}return s}
const AC_WID=[11,7,11,14,17,9,10,10,10,10,11,14,24],AC_R=[5,6,7,8,9,10,11];
const AC_NOTE='This is a computer generated ACCOUNT COPY and needs no signature.';
function dataBytes(u){const b=atob(String(u).split(',')[1]||''),a=new Uint8Array(b.length);for(let i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a}
function imgDim(u){return new Promise(ok=>{const i=new Image();i.onload=()=>ok({w:i.naturalWidth||1,h:i.naturalHeight||1});i.onerror=()=>ok(null);i.src=u})}
async function acImg(u,bw,bh){if(!u||!/^data:image\/(png|jpe?g)/.test(u))return null;const dm=await imgDim(u);if(!dm)return null;const k=Math.min(bw/dm.w,bh/dm.h);return{bytes:dataBytes(u),ext:/^data:image\/png/.test(u)?'png':'jpeg',w:dm.w*k,h:dm.h*k}}
async function acPdfM(m,opt){opt=opt||{};
 const {PDFDocument,StandardFonts,rgb}=window.PDFLib,pdf=await PDFDocument.create(),F1=await pdf.embedFont(StandardFonts.Helvetica),F2=await pdf.embedFont(StandardFonts.HelveticaBold);
 const W=842,H=595,M=24,CW=W-2*M,INK=rgb(.07,.07,.07),GR=rgb(.89,.91,.93),LN=rgb(.4,.4,.4);
 const cl=s=>String(s==null?'':s).replace(/₹/g,'Rs.').replace(/\s+/g,' ').replace(/[^\x20-\x7E -ÿ]/g,'?');
 let page,y;const np=()=>{page=pdf.addPage([W,H]);y=H-M};np();
 const tw=(s,f,z)=>f.widthOfTextAtSize(cl(s),z);
 const txt=(s,x,yy,z,f,c)=>page.drawText(cl(s),{x,y:yy,size:z,font:f||F1,color:c||INK});
 const box=(x,yTop,w,h,o)=>page.drawRectangle({x,y:yTop-h,width:w,height:h,borderColor:LN,borderWidth:.6,color:o&&o.fill});
 const wrap=(s,w,f,z)=>{const out=[];String(s==null?'':s).split('\n').forEach(par=>{let cur='';String(par).split(' ').forEach(wd=>{const nx=cur?cur+' '+wd:wd;if(tw(nx,f,z)<=w){cur=nx;return}if(cur){out.push(cur);cur=''}
   if(tw(wd,f,z)<=w){cur=wd;return}let ch='';for(const c of wd){if(tw(ch+c,f,z)<=w)ch+=c;else{out.push(ch);ch=c}}cur=ch});out.push(cur)});return out};
 const need=h=>{if(y-h<M+12){np();return true}return false};
 const ctr=(s,z,f)=>{txt(s,(W-tw(s,f||F1,z))/2,y-z,z,f);y-=z+3};
 /* header */
 if(m.logo){try{const lg=/^data:image\/png/.test(m.logo)?await pdf.embedPng(m.logo):await pdf.embedJpg(m.logo),k=Math.min(150/lg.width,42/lg.height),w=lg.width*k,h=lg.height*k;page.drawImage(lg,{x:M,y:y-h,width:w,height:h});y-=h+4}catch(x){}}
 ctr(m.company,15,F2);
 if(m.addr)wrap(m.addr,CW-100,F1,8.5).forEach(l=>ctr(l,8.5));
 m.contact.forEach(l=>ctr(l,8.5));
 ctr('Branch : '+m.branch,9);
 y-=2;{const tt='Account Copy',z=12,x0=(W-tw(tt,F2,z))/2;txt(tt,x0,y-z,z,F2);page.drawLine({start:{x:x0,y:y-z-1.5},end:{x:x0+tw(tt,F2,z),y:y-z-1.5},thickness:.7,color:INK});
  const rd='Report Date : '+m.date;txt(rd,W-M-tw(rd,F2,9),y-9,9,F2);y-=z+6}
 m.heads.forEach(l=>wrap(l,CW,F1,7.5).forEach(x=>ctr(x,7.5)));
 y-=6;
 /* member box */
 const x1=M+8,w1=215,xp=x1+w1+8,wp=78,x2=xp+wp+10,w2=250,x3=x2+w2+10,w3=M+CW-8-x3,LH=10.5,FS=8.5;
 const c1=m.left.map(x=>[x[1]?'b':'n',x[0]]);
 const c1l=[];c1.forEach(([k,s])=>wrap(s,w1,k==='b'?F2:F1,FS).forEach(l=>c1l.push([k,l])));
 const kvs=(arr,w)=>arr.map(([k,v])=>[k,String(v==null?'':v)]);
 const k2=kvs(m.k2),k3=kvs(m.k3);
 const mh=Math.max(c1l.length,k2.length,k3.length,7)*LH+12;need(mh+6);
 box(M,y,CW,mh);const top=y-6;
 c1l.forEach(([k,l],i)=>txt(l,x1,top-FS-i*LH+1,FS,k==='b'?F2:F1));
 page.drawRectangle({x:xp,y:top-76,width:wp,height:76,borderColor:rgb(.55,.55,.55),borderWidth:.6});
 let ph=false;const pph=opt.photo||'';if(pph){try{const im=/^data:image\/png/.test(pph)?await pdf.embedPng(pph):await pdf.embedJpg(pph),k=Math.max(wp/im.width,76/im.height);page.drawImage(im,{x:xp+(wp-im.width*k)/2,y:top-76+(76-im.height*k)/2,width:im.width*k,height:im.height*k});ph=true}catch(x){}}
 if(!ph){txt('No image',xp+(wp-tw('No image',F1,8))/2,top-36,8,F1,rgb(.4,.4,.4));txt('available',xp+(wp-tw('available',F1,8))/2,top-46,8,F1,rgb(.4,.4,.4))}
 const kvDraw=(arr,x,w,yy)=>arr.forEach(([k,v],i)=>{txt(k,x,yy-FS-i*LH+1,FS,F2);txt(': '+v,x+92,yy-FS-i*LH+1,FS,F1)});
 kvDraw(k2,x2,w2,top);kvDraw(k3,x3,w3,top);y-=mh+8;
 /* payment score */
 if(m.score){const s={score:m.score.v},has=s.score!=null,col=!has?rgb(.6,.65,.68):s.score>=800?rgb(.08,.5,.24):s.score>=700?rgb(.4,.64,.05):s.score>=600?rgb(.85,.47,.02):s.score>=500?rgb(.92,.35,.05):rgb(.72,.11,.11);
  const msg=m.score.msg;
  const stats=m.score.stats;
  const bh=62;need(bh+8);box(M,y,CW,bh,{fill:rgb(.96,.98,.97)});
  const gx=M+60,gy=y-48,R=36,seg=[[300,500,rgb(.86,.15,.15)],[500,600,rgb(.98,.45,.09)],[600,700,rgb(.96,.62,.04)],[700,800,rgb(.52,.8,.09)],[800,900,rgb(.09,.64,.29)]];
  seg.forEach(([a,b,c])=>{const A=[];for(let v=a;v<=b-2;v+=4)A.push(v);A.push(b-2);for(let i=0;i<A.length-1;i++){const p1=Math.PI*(1-(A[i]-300)/600),p2=Math.PI*(1-(A[i+1]-300)/600);page.drawLine({start:{x:gx+R*Math.cos(p1),y:gy+R*Math.sin(p1)},end:{x:gx+R*Math.cos(p2),y:gy+R*Math.sin(p2)},thickness:6,color:has?c:rgb(.84,.86,.87)})}});
  if(has){const a=Math.PI*(1-(s.score-300)/600);page.drawCircle({x:gx+R*Math.cos(a),y:gy+R*Math.sin(a),size:4.5,color:rgb(1,1,1),borderColor:col,borderWidth:2})}
  const sc=has?String(s.score):'--';txt(sc,gx-tw(sc,F2,17)/2,gy+2,17,F2,col);txt('out of 900',gx-tw('out of 900',F1,6.5)/2,gy-7,6.5,F1,rgb(.35,.35,.35));
  const tx=M+122;txt('PAYMENT SCORE',tx,y-16,9,F2);const gt=m.score.g;page.drawRectangle({x:tx+tw('PAYMENT SCORE',F2,9)+6,y:y-19,width:tw(gt,F2,8)+8,height:12,color:col});txt(gt,tx+tw('PAYMENT SCORE',F2,9)+10,y-16.5,8,F2,rgb(1,1,1));
  txt(msg,tx,y-30,8.5,F1);txt(stats,tx,y-44,8,F1);y-=bh+8}
 /* generic table helpers */
 const cellT=(x,yTop,w,h,s,o)=>{o=o||{};box(x,yTop,w,h,{fill:o.fill});const f=o.b?F2:F1,z=o.z||7.5,ls=wrap(s,w-6,f,z);const th=ls.length*(z+2);let yy=yTop-(o.vc?(h-th)/2:2.5)-z;ls.forEach(l=>{const tx=o.al==='r'?x+w-3-tw(l,f,z):o.al==='c'?x+(w-tw(l,f,z))/2:x+3;txt(l,tx,yy+1,z,f);yy-=z+2})};
 const rowH=(cells,ws,f,z)=>Math.max(...cells.map((c,i)=>wrap(c,ws[i]-6,f,z).length))*(z+2)+5;
 const drawRow=(x0,ws,cells,o)=>{o=o||{};const f=o.b?F2:F1,z=o.z||7.5,h=rowH(cells,ws,f,z);if(y-h<M+12){np();if(o.hdr)o.hdr()}let x=x0;cells.forEach((c,i)=>{cellT(x,y,ws[i],h,c,{b:o.b,z,fill:o.fill,al:(o.r||[]).includes(i)?'r':(o.al||'l')});x+=ws[i]});y-=h};
 /* guarantors */
 {const gu=m.guar,ws=[238,400,CW-638],hd=()=>drawRow(M,ws,['Guarantor Name','Address','City Name'],{b:1,fill:GR,al:'c'});
  need(40);hd();if(gu.length)gu.forEach(x=>drawRow(M,ws,x,{hdr:hd}));else drawRow(M,ws,['None recorded','',''],{});y-=8}
 /* main receipt table */
 {const ws=[52,38,52,62,82,46,52,46,48,44,52,62],used=ws.reduce((a,b)=>a+b,0);ws.push(CW-used);const xs=[];ws.reduce((a,w)=>(xs.push(a),a+w),M);
  const head=()=>{if(y-34<M+12)np();const h1=15,h2=15,Y=y;
   const spans=[[2,7],[11,12]].flat();
   cellT(xs[0],Y,ws[0]+ws[1],h1,'Receipt Details',{b:1,fill:GR,al:'c',vc:1,z:7});cellT(xs[8],Y,ws[8]+ws[9]+ws[10],h1,'Receipt Information',{b:1,fill:GR,al:'c',vc:1,z:7});
   [[2,'Mode'],[3,'Cheque / UTR No'],[4,'Inst. & Month and Year'],[5,'Dividend'],[6,'Net Payable'],[7,'Inst Amt'],[11,'Credit or Due'],[12,'Remarks']].forEach(([i,s])=>cellT(xs[i],Y,ws[i],h1+h2,s,{b:1,fill:GR,al:'c',vc:1,z:7}));
   [[0,'Date'],[1,'No'],[8,'Sub. Amt'],[9,'Charges'],[10,'Rect. Total']].forEach(([i,s])=>cellT(xs[i],Y-h1,ws[i],h2,s,{b:1,fill:GR,al:'c',vc:1,z:7}));y-=h1+h2};
  const R=[5,6,7,8,9,10,11];head();
  if(!m.rows.length)drawRow(M,[CW],['No installment has been paid yet.'],{al:'c',hdr:head});
  m.rows.forEach(x=>drawRow(M,ws,x,{r:R,hdr:head}));
  drawRow(M,ws,m.foot,{r:R,b:1,hdr:head,fill:rgb(.95,.96,.97)})}
 y-=10;





 y-=10;
 /* summary */
 {const pr=m.sr;need(Math.max(100,24+pr.length*16));const ws=[70,90,80,90],hd=()=>drawRow(M,ws,['Installment No','Month','Dividend','Net Due'],{b:1,fill:GR,al:'c'}),y0=y;hd();pr.forEach(q=>drawRow(M,ws,q,{r:[2,3]}));const yEnd=y;
  const sx=M+360,sw=250;let sy=y0;m.sum.forEach(([k,v,b])=>{const f=b?F2:F1;txt(k,sx+4,sy-10,8.5,f);txt(v,sx+sw-4-tw(v,f,8.5),sy-10,8.5,f);page.drawLine({start:{x:sx,y:sy-14},end:{x:sx+sw,y:sy-14},thickness:b?.8:.4,color:b?INK:rgb(.75,.75,.75)});sy-=15});
  y=Math.min(y,sy)-10}
 /* cheque returns */
 if(m.rets.length){const rr=m.rets,ws=[70,60,80,130,90,80,80,70];need(40+rr.length*16);txt('Cheque Returns',M,y-10,9,F2);y-=16;drawRow(M,ws,['Receipt Date','Receipt No','Cheque No','Bank','Inst.','Amount','Returned On','Charges'],{b:1,fill:GR,al:'c'});rr.forEach(q=>drawRow(M,ws,q,{r:[5,7]}));y-=10}
 /* auction particulars */
 if(m.auc){const A=m.auc,adjs=A.adjs,kv=A.kv;
  const bh=kv.length*LH+24;need(bh+8);const y0=y;box(M,y,300,bh);page.drawRectangle({x:M,y:y-14,width:300,height:14,color:GR,borderColor:LN,borderWidth:.6});txt('Auction Particulars',M+(300-tw('Auction Particulars',F2,8.5))/2,y-11,8.5,F2);
  kv.forEach(([k,v],i)=>{txt(k,M+6,y-14-FS-3-i*LH,FS,F2);txt(': '+v,M+150,y-14-FS-3-i*LH,FS,F1)});
  let yEnd=y0-bh;
  if(adjs.length&&!A.co){const ws=[70,150,70],x0=M+320;y=y0;txt('BP Adjustments',x0,y-9,8.5,F2);y-=13;drawRow(x0,ws,['Rect Date','Grp & Chit No','Rect Amt'],{b:1,fill:GR,al:'c'});adjs.forEach(x=>drawRow(x0,ws,x,{r:[2]}));drawRow(x0,ws,['','Total',A.adj],{r:[2],b:1});yEnd=Math.min(yEnd,y)}
  y=yEnd-10;
  if(!A.co){const ws=[80,50,70,70,70,150,80,CW-570],hd=()=>drawRow(M,ws,['Payment Date','Series','Voucher No','Amount','Mode','Cheque / UTR No','Issued Date','Bank Name'],{b:1,fill:GR,al:'c'});need(50);hd();
   if(A.pays.length)A.pays.forEach(x=>drawRow(M,ws,x,{r:[3],hdr:hd}));else drawRow(M,[CW],['No payment made yet.'],{hdr:hd});y-=10}
  if(!A.co){need(46);const bx=M,bw=200;box(bx,y,bw,38);page.drawRectangle({x:bx,y:y-14,width:bw,height:14,color:GR,borderColor:LN,borderWidth:.6});txt('Charges Particulars',bx+(bw-tw('Charges Particulars',F2,8.5))/2,y-11,8.5,F2);
   txt('GST',bx+6,y-26,FS,F2);txt(': '+A.gst,bx+70,y-26,FS,F1);txt('Total',bx+6,y-35,FS,F2);txt(': '+A.gst,bx+70,y-35,FS,F1);y-=48}
 }
 {const bv=m.bv||[];if(bv.length){need(40);txt('Bid Advance Paid',M,y-9,8.5,F2);y-=13;const ws=[70,70,60,110,170,80,80,CW-640],hd=()=>drawRow(M,ws,['Date','Voucher No','Mode','Cheque / UTR No','Bank Name','Amount','Adjusted','Status'],{b:1,fill:GR,al:'c'});hd();bv.forEach(x=>drawRow(M,ws,x,{r:[5,6],hdr:hd}));y-=10}}
 /* footer note and signatures */
 need(70);txt('This is a computer generated ACCOUNT COPY and needs no signature.',M,y-9,8,F1);y-=44;
 ['Accountant','Branch Manager','Managing Director'].forEach((s,i,ar)=>{const x=i===0?M:i===ar.length-1?M+CW-140:M+(CW-140)/2;page.drawLine({start:{x,y},end:{x:x+140,y},thickness:.7,color:INK});txt(s,x+(140-tw(s,F2,9))/2,y-11,9,F2)});
 const pgs=pdf.getPages();pgs.forEach((pg,i)=>{const s='Page '+(i+1)+' of '+pgs.length;pg.drawText(s,{x:W-M-tw(s,F1,8),y:12,size:8,font:F1,color:rgb(.35,.35,.35)})});
 return new Blob([await pdf.save()],{type:'application/pdf'})}
async function acXlsxM(m,opt){opt=opt||{};
 const NC=13,fonts=[],fills=['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>'],borders=['<border><left/><right/><top/><bottom/><diagonal/></border>'],xfs=[],cache={};
 const reg=(arr,k)=>{let i=arr.indexOf(k);if(i<0){arr.push(k);i=arr.length-1}return i};
 const fo=(b,z,c,u)=>reg(fonts,`<font>${b?'<b/>':''}${u?'<u/>':''}<sz val="${z}"/><color rgb="FF${c||'111111'}"/><name val="Calibri"/></font>`);
 const fi=c=>c?reg(fills,`<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`):0;
 const bo=s=>{if(!s)return 0;const e=k=>s.includes(k[0])?`<${k} style="thin"><color rgb="FF555555"/></${k}>`:`<${k}/>`;return reg(borders,`<border>${e('left')}${e('right')}${e('top')}${e('bottom')}<diagonal/></border>`)};
 fo(0,10);
 const sx=o=>{const k=JSON.stringify(o||{});if(cache[k]!=null)return cache[k];o=o||{};const x=`<xf numFmtId="0" fontId="${fo(o.b,o.z||10,o.c,o.u)}" fillId="${fi(o.f)}" borderId="${bo(o.bd)}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${o.h||'left'}" vertical="${o.v||'center'}" wrapText="1"/></xf>`;xfs.push(x);return cache[k]=xfs.length-1};
 sx({});
 const cells=new Map(),merges=[],hts={},imgs=[];let r=1;
 const key=(a,b)=>a*100+b,put=(row,c0,v,o,cs,rs)=>{cs=cs||1;rs=rs||1;for(let i=0;i<rs;i++)for(let j=0;j<cs;j++)cells.set(key(row+i,c0+j),{v:i||j?'':v,o});if(cs>1||rs>1)merges.push(colL(c0)+row+':'+colL(c0+cs-1)+(row+rs-1))};
 const box=(r1,c1,r2,c2)=>{for(let i=r1;i<=r2;i++)for(let j=c1;j<=c2;j++){const k=key(i,j),c=cells.get(k)||{v:'',o:{}};const s=(i===r1?'t':'')+(i===r2?'b':'')+(j===c1?'l':'')+(j===c2?'r':'');c.o=Object.assign({},c.o,{bd:[...new Set((c.o.bd||'')+s)].join('')});cells.set(k,c)}};
 const all=(row,c0,v,o,cs)=>put(row,c0,v,o,cs||NC);
 const GR='E4E8EE',px=c=>Math.round(AC_WID[c]*7+5),pxTo=x=>{let c=0;while(c<NC-1&&x>px(c)){x-=px(c);c++}return{col:c,off:Math.max(0,x)}};
 const totPx=AC_WID.reduce((a,w,i)=>a+px(i),0);
 /* logo and header */
 const lg=await acImg(m.logo,150*1.333,48*1.333);
 if(lg){for(let i=0;i<3;i++)hts[r+i]=19;imgs.push({img:lg,col:0,off:3,row:r-1,roff:3});r+=3}
 m.top.forEach((x,i)=>{all(r,0,x,{b:i===0,z:i===0?14:10,h:'center'});if(i===0)hts[r]=22;r++});
 put(r,0,'',{});put(r,3,'Account Copy',{b:1,u:1,z:12,h:'center'},7);put(r,10,'Report Date : '+m.date,{h:'right'},3);hts[r]=20;r++;
 m.heads.forEach(x=>{all(r,0,x,{z:9,h:'left'});r++});
 r++;
 /* member block */
 {const n=Math.max(m.left.length,8,m.k3.length),top=r;
  m.left.forEach((x,i)=>put(r+i,0,x[0],{b:x[1]},4));
  m.k2.forEach((x,i)=>{put(r+i,6,x[0],{b:1},2);put(r+i,8,': '+x[1],{},2)});
  m.k3.forEach((x,i)=>{put(r+i,10,x[0],{b:1},2);put(r+i,12,': '+x[1],{})});
  const ph=await acImg(opt.photo||'',(px(4)+px(5)-12),n*20-8);
  put(r,4,ph?'':'No image available',{h:'center',c:'666666',z:9,bd:'tblr'},2,n);
  if(ph)imgs.push({img:ph,col:4,off:Math.round((px(4)+px(5)-ph.w)/2),row:top-1,roff:Math.round((n*20-ph.h)/2)});
  for(let i=0;i<n;i++)hts[r+i]=16;
  box(top,0,top+n-1,NC-1);r+=n}
 /* score */
 if(m.score){const s=m.score,o={f:'F3F8F5'};put(r,0,s.num,{b:1,z:22,c:s.col,h:'center',f:'F3F8F5'},2,3);
  put(r,2,'PAYMENT SCORE   '+s.grade,{b:1,c:s.col,f:'F3F8F5',z:11},NC-2);put(r+1,2,s.msg,o,NC-2);put(r+2,2,s.stats,{f:'F3F8F5',z:9},NC-2);hts[r]=20;box(r,0,r+2,NC-1);r+=3}
 r++;
 /* guarantors */
 {const hd={b:1,f:GR,h:'center',bd:'tblr'};put(r,0,'Guarantor Name',hd,3);put(r,3,'Address',hd,8);put(r,11,'City Name',hd,2);r++;
  if(m.guar.length)m.guar.forEach(x=>{put(r,0,x[0],{bd:'tblr'},3);put(r,3,x[1],{bd:'tblr'},8);put(r,11,x[2],{bd:'tblr'},2);r++});else{put(r,0,'None recorded',{c:'666666',bd:'tblr'},NC);r++}}
 r++;
 /* receipt table */
 {const hd={b:1,f:GR,h:'center',bd:'tblr'};
  put(r,0,'Receipt Details',hd,2);put(r,8,'Receipt Information',hd,3);
  [[2,'Mode'],[3,'Cheque / UTR No'],[4,'Inst. & Month and Year'],[5,'Dividend'],[6,'Net Payable'],[7,'Inst Amt'],[11,'Credit or Due'],[12,'Remarks']].forEach(([c,s])=>put(r,c,s,hd,1,2));
  [[0,'Date'],[1,'No'],[8,'Sub. Amt'],[9,'Charges'],[10,'Rect. Total']].forEach(([c,s])=>put(r+1,c,s,hd));r+=2;
  if(!m.rows.length){put(r,0,'No installment has been paid yet.',{h:'center',bd:'tblr'},NC);r++}
  m.rows.forEach(x=>{x.forEach((v,c)=>put(r,c,v,{bd:'tblr',h:AC_R.includes(c)?'right':'left',v:'top'}));r++});
  m.foot.forEach((v,c)=>put(r,c,v,{b:1,f:'F3F5F8',bd:'tblr',h:AC_R.includes(c)?'right':'left'}));r++}
 r++;
 if(m.rets&&m.rets.length){put(r,0,'Cheque Returns',{b:1},4);r++;['Receipt Date','Receipt No','Cheque No','Bank','Inst.','Amount','Returned On','Charges'].forEach((h,i)=>put(r,i,h,{b:1,f:GR,h:'center',bd:'tblr'}));r++;m.rets.forEach(x=>{x.forEach((v,i)=>put(r,i,v,{bd:'tblr',h:i>4?'right':'left'}));r++});r++}
 /* summary */
 {const hd={b:1,f:GR,h:'center',bd:'tblr'},r0=r;[['Installment No',0,2],['Month',2,2],['Dividend',4,2],['Net Due',6,2]].forEach(([s,c,w])=>put(r,c,s,hd,w));
  m.sr.forEach((row,j)=>row.forEach((v,i)=>put(r+1+j,i*2,v,{bd:'tblr',h:i>1?'right':'left'},2)));
  m.sum.forEach((x,i)=>{put(r0+i,10,x[0],{b:x[2],bd:x[2]?'t':'b'},2);put(r0+i,12,x[1],{b:x[2],h:'right',bd:x[2]?'t':'b'})});r+=Math.max(5,m.sr.length+2)}
 r++;
 /* auction */
 if(m.auc){const a=m.auc,r0=r;put(r,0,'Auction Particulars',{b:1,f:GR,h:'center'},5);r++;a.kv.forEach(x=>{put(r,0,x[0],{b:1},3);put(r,3,': '+x[1],{},2);r++});box(r0,0,r-1,4);
  let r2=r0;if(a.adjs.length){put(r2,6,'BP Adjustments',{b:1},NC-6);r2++;const hd={b:1,f:GR,h:'center',bd:'tblr'};put(r2,6,'Rect Date',hd,2);put(r2,8,'Grp & Chit No',hd,3);put(r2,11,'Rect Amt',hd,2);r2++;
   a.adjs.forEach(x=>{put(r2,6,x[0],{bd:'tblr'},2);put(r2,8,x[1],{bd:'tblr'},3);put(r2,11,x[2],{bd:'tblr',h:'right'},2);r2++});put(r2,6,'',{bd:'tblr'},2);put(r2,8,'Total',{b:1,bd:'tblr',h:'right'},3);put(r2,11,a.adj,{b:1,bd:'tblr',h:'right'},2);r2++}
  r=Math.max(r,r2)+1;
  if(!a.co){const hd={b:1,f:GR,h:'center',bd:'tblr'},sp=[[0,2],[2,1],[3,1],[4,2],[6,2],[8,2],[10,1],[11,2]];['Payment Date','Series','Voucher No','Amount','Mode','Cheque / UTR No','Issued Date','Bank Name'].forEach((s,i)=>put(r,sp[i][0],s,hd,sp[i][1]));r++;
   if(a.pays.length)a.pays.forEach(x=>{x.forEach((v,i)=>put(r,sp[i][0],v,{bd:'tblr',h:i===3?'right':'left'},sp[i][1]));r++});else{put(r,0,'No payment made yet.',{bd:'tblr'},NC);r++}}
  if(!a.co){r++;const r1=r;put(r,0,'Charges Particulars',{b:1,f:GR,h:'center'},4);put(r+1,0,'GST',{b:1},2);put(r+1,2,': '+a.gst,{},2);put(r+2,0,'Total',{b:1},2);put(r+2,2,': '+a.gst,{},2);box(r1,0,r+2,3);r+=3}
  r++}
 all(r,0,AC_NOTE,{z:9});r++;hts[r]=34;r++;
 [[0,'Accountant'],[5,'Branch Manager'],[10,'Managing Director']].forEach(([c,s])=>put(r,c,s,{b:1,h:'center',bd:'t'},3));
 /* serialize */
 const rowsXml=[];const maxR=Math.max(...[...cells.keys()].map(k=>Math.floor(k/100)));
 for(let i=1;i<=maxR;i++){const cs=[];for(let c=0;c<NC;c++){const x=cells.get(key(i,c));if(!x)continue;const s=sx(x.o),ref=colL(c)+i;cs.push(x.v===''||x.v==null?`<c r="${ref}" s="${s}"/>`:`<c r="${ref}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${X(x.v)}</t></is></c>`)}
  rowsXml.push(`<row r="${i}"${hts[i]?` ht="${hts[i]}" customHeight="1"`:''}>${cs.join('')}</row>`)}
 const E9=9525,anchors=imgs.map((im,i)=>`<xdr:oneCellAnchor><xdr:from><xdr:col>${im.col}</xdr:col><xdr:colOff>${Math.round(im.off*E9)}</xdr:colOff><xdr:row>${im.row}</xdr:row><xdr:rowOff>${Math.round((im.roff||0)*E9)}</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(im.img.w*E9)}" cy="${Math.round(im.img.h*E9)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i+2}" name="Picture ${i+1}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId${i+1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(im.img.w*E9)}" cy="${Math.round(im.img.h*E9)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join('');
 const sheet=HDR+`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${AC_WID.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml.join('')}</sheetData><mergeCells count="${merges.length}">${merges.map(x=>`<mergeCell ref="${x}"/>`).join('')}</mergeCells><pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>${imgs.length?'<drawing r:id="rId1"/>':''}</worksheet>`;
 const files=[
  {name:'[Content_Types].xml',data:HDR+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+(imgs.length?'<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>':'')+'</Types>'},
  {name:'_rels/.rels',data:HDR+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
  {name:'xl/workbook.xml',data:HDR+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Account Copy" sheetId="1" r:id="rId1"/></sheets></workbook>'},
  {name:'xl/_rels/workbook.xml.rels',data:HDR+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'},
  {name:'xl/styles.xml',data:HDR+`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`},
  {name:'xl/worksheets/sheet1.xml',data:sheet}];
 if(imgs.length){files.push({name:'xl/worksheets/_rels/sheet1.xml.rels',data:HDR+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'},
  {name:'xl/drawings/drawing1.xml',data:HDR+`<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${anchors}</xdr:wsDr>`},
  {name:'xl/drawings/_rels/drawing1.xml.rels',data:HDR+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+imgs.map((im,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i+1}.${im.img.ext}"/>`).join('')+'</Relationships>'});
  imgs.forEach((im,i)=>files.push({name:`xl/media/image${i+1}.${im.img.ext}`,data:im.img.bytes}))}
 return zipStore(files)}
window.ACDOC={pdf:acPdfM,xlsx:acXlsxM};
})();
