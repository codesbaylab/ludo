/* Table Kings reels: deterministic frame renderer. R.frame(t) draws the reel at time t (seconds). */
const $=s=>document.querySelector(s);
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const seg=(t,a,b)=>clamp((t-a)/(b-a));
const eo=x=>1-Math.pow(1-x,3);
const eb=x=>{const c=2.70158;return 1+c*Math.pow(x-1,3)+1.70158*Math.pow(x-1,2)};
const lerp=(a,b,x)=>a+(b-a)*x;
const el=(id)=>document.getElementById(id);
const BX=80,BY=728; // window body origin on the stage

/* ---------- small builders ---------- */
const pipsMap={1:[4],2:[0,8],3:[0,4,8],4:[0,2,6,8],5:[0,2,4,6,8],6:[0,2,3,5,6,8]};
const dice=(n,s=150,extra='')=>`<div class="abs" style="width:${s}px;height:${s}px;border-radius:${s*.2}px;background:#fff;box-shadow:0 10px 24px rgba(0,0,0,.4);display:grid;grid-template:repeat(3,1fr)/repeat(3,1fr);padding:${s*.12}px;${extra}">${
 [0,1,2,3,4,5,6,7,8].map(i=>`<i style="display:${pipsMap[n].includes(i)?'block':'none'};width:${s*.17}px;height:${s*.17}px;border-radius:50%;background:#14141a;place-self:center"></i>`).join('')}</div>`;
const card=(r,s,x,y,rot,id)=>`<div class="card ${'♥♦'.includes(s)?'red':'blk'}" id="${id}" style="left:${x}px;top:${y}px;transform:rotate(${rot}deg)">${r}<small>${s}</small></div>`;
const chip=(txt,bg,fg,x,y,id)=>`<div class="abs" id="${id}" style="left:${x}px;top:${y}px;background:${bg};color:${fg};border-radius:30px;padding:10px 22px;font:800 26px IN;white-space:nowrap">${txt}</div>`;
const qr=(x,y,s,id)=>{let h=`<div class="abs" id="${id}" style="left:${x}px;top:${y}px;width:${s}px;height:${s}px;background:#fff;border-radius:14px;padding:14px;display:grid;grid-template:repeat(15,1fr)/repeat(15,1fr);gap:0">`;
 let seed=7;for(let i=0;i<225;i++){const r=i%15,c=Math.floor(i/15);const fin=(r<5&&c<5)||(r>9&&c<5)||(r<5&&c>9);seed=(seed*9301+49297)%233280;const lr=r%10,lc=c%10;const on=fin?((r<5&&c<5||r>9&&c<5||r<5&&c>9)&&((r%10<5?r%10:r-10)%4==0||(c%10<5?c%10:c-10)%4==0||(r%10==2&&c%10==2)||(r>9&&c<5&&((r-10)%4==0||c%4==0||(r==12&&c==2)))||(c>9&&r<5&&((c-10)%4==0||r%4==0||(r==2&&c==12))))):(seed/233280>.5);h+=`<i style="background:${on?'#14141a':'#fff'}"></i>`}return h+'</div>'};

/* cursor path: pts=[[t,x,y,click?]] in body coords */
function cursor(t,pts){
  const c=el('cursor');c.style.display='block';
  let x=pts[0][1],y=pts[0][2],sc=1;
  for(let i=1;i<pts.length;i++){const a=pts[i-1],b=pts[i];
    if(t>=a[0]&&t<=b[0]){const k=eo(seg(t,a[0],b[0]));x=lerp(a[1],b[1],k);y=lerp(a[2],b[2],k)}
    else if(t>b[0]){x=b[1];y=b[2]}}
  pts.forEach(p=>{if(p[3]){const d=t-p[0];if(d>=0&&d<.3)sc=1-.25*Math.sin(d/.3*Math.PI)}});
  c.style.transform=`translate(${BX+x}px,${BY+y}px) scale(${sc})`;
}
const hideCursor=()=>{el('cursor').style.display='none'};
const typed=(s,t,t0,cps=14)=>s.slice(0,Math.floor(clamp((t-t0)*cps,0,s.length)));
const pop=(id,t,t0)=>{const e=el(id);if(!e)return;const k=seg(t,t0,t0+.35);e.style.opacity=k;e.style.transform=(e.dataset.r?`rotate(${e.dataset.r}deg) `:'')+`scale(${.6+.4*eb(k)})`};

/* ---------- visuals: build(b) fills window body, tick(t) animates ---------- */
const V={};

V.hook={title:'table-kings.onrender.com',
 build(b){b.innerHTML=`
  <img id="hl" src="assets/logo.png" class="abs" style="left:350px;top:70px;width:220px;height:220px;border-radius:50px;box-shadow:0 20px 50px rgba(0,0,0,.5)">
  <div id="ht" class="abs" style="left:0;right:0;top:320px;text-align:center;font:900 92px IN;color:#e0b84a;letter-spacing:2px">TABLE KINGS</div>
  <div id="hs" class="abs" style="left:0;right:0;top:430px;text-align:center;font:700 38px IN;color:#cfe3da">Ludo &amp; Rummy · play for real prizes</div>
  ${dice(6,130,'left:90px;top:470px').replace('class="abs"','class="abs" id="hd1"')}
  ${dice(4,110,'right:100px;top:500px').replace('class="abs"','class="abs" id="hd2"')}
  ${card('A','♠',200,500,-14,'hc1')}${card('K','♥',600,520,12,'hc2')}`},
 tick(t){hideCursor();const k=eb(seg(t,.1,.7));el('hl').style.transform=`scale(${k})`;
  el('ht').style.opacity=seg(t,.5,.9);el('hs').style.opacity=seg(t,.9,1.3);
  [['hd1',0,-8],['hd2',.3,10],['hc1',.2,-14],['hc2',.5,12]].forEach(([id,d,r],i)=>{const e=el(id),k=eb(seg(t,.9+d,1.4+d));e.style.opacity=k>0?1:0;e.style.transform=`translateY(${(1-k)*140+Math.sin(t*2+i)*8}px) rotate(${r+Math.sin(t*1.5+i)*4}deg)`})}};

V.lobby={title:'Lobby · Free Play',
 build(b){b.innerHTML=`
  <div class="abs" style="left:40px;top:26px;font:900 26px IN;color:#9fc4b6;letter-spacing:2px">FREE PLAY</div>
  <div class="tile" id="l1" style="left:40px;top:76px;width:410px;height:150px">Quick Match</div>
  <div class="tile" id="l2" style="left:470px;top:76px;width:410px;height:150px">Create Room</div>
  <div class="tile" id="l3" style="left:40px;top:250px;width:840px;height:120px">Play vs Computer</div>
  <div class="tile" id="l4" style="left:40px;top:394px;width:840px;height:120px;justify-content:space-between;padding:0 36px"><span>Join with code</span><span class="mono" style="background:#0f2b24;padding:10px 22px;border-radius:14px;color:#e0b84a">K7Q4MX</span></div>
  <div class="abs" id="lf" style="left:40px;top:560px;width:840px;height:90px;border-radius:22px;background:#e0b84a;color:#14141a;font:900 34px IN;display:flex;align-items:center;justify-content:center;opacity:0">Finding players…</div>`},
 tick(t){cursor(t,[[0,700,500],[1.2,250,150],[1.6,250,150,true]]);
  const hit=t>1.6;el('l1').style.background=hit?'#e8743b':'#17463a';el('l1').style.transform=hit?'scale(1.03)':'none';
  [ 'l2','l3','l4'].forEach((id,i)=>{const k=eo(seg(t,.1+i*.1,.5+i*.1));el(id).style.opacity=k});
  const f=el('lf');f.style.opacity=seg(t,1.8,2.1);f.textContent='Finding players'+'.'.repeat(1+Math.floor(t*3)%3)}};

V.cash={title:'Lobby · Cash Tables',
 build(b){b.innerHTML=`
  <div class="abs" style="left:40px;top:26px;font:900 26px IN;color:#9fc4b6;letter-spacing:2px">CASH TABLES</div>
  <div class="tile" id="c1" style="left:40px;top:76px;width:410px;height:200px;flex-direction:column;font-size:60px;color:#e0b84a">$0.25<span style="font:700 26px IN;color:#cfe3da">per game</span></div>
  <div class="tile" id="c2" style="left:470px;top:76px;width:410px;height:200px;flex-direction:column;font-size:60px;color:#e0b84a">$1<span style="font:700 26px IN;color:#cfe3da">per game</span></div>
  <div class="tile" id="c3" style="left:40px;top:300px;width:840px;height:110px;color:#e0b84a">+ Create Cash Room</div>
  <div class="abs" id="lock" style="left:40px;top:76px;width:840px;height:334px;border-radius:22px;background:rgba(10,24,20,.82);display:flex;align-items:center;justify-content:center;font:900 44px IN;color:#fff;flex-direction:column;gap:14px"><div style="font-size:84px">🔒</div>Pro members only</div>
  <div class="abs" id="pro" style="left:140px;top:470px;width:640px;height:130px;border-radius:30px;background:#e8743b;color:#fff;font:900 52px IN;display:flex;align-items:center;justify-content:center">★ Go Pro</div>
  <div class="abs" id="ok" style="left:40px;top:640px;width:840px;text-align:center;font:800 32px IN;color:#9fe0b8;opacity:0">Unlocked ✓ wallet funds → real stakes</div>`},
 tick(t){cursor(t,[[0,760,300],[1.0,460,540],[1.5,460,540,true]]);
  const u=eo(seg(t,1.6,2.1));el('lock').style.opacity=1-u;el('lock').style.pointerEvents='none';
  const pr=el('pro');pr.style.background=t>1.5?'#2fa86b':'#e8743b';pr.textContent=t>1.5?'Pro ✓':'★ Go Pro';
  ['c1','c2','c3'].forEach(i=>el(i).style.boxShadow=u>0?`0 0 ${30*u}px rgba(224,184,74,${.55*u})`:'none');
  el('ok').style.opacity=seg(t,2.1,2.5)}};

V.rummy={title:'Rummy · Your hand',
 build(b){const hand=[['4','♥'],['5','♥'],['6','♥'],['9','♠'],['9','♦'],['9','♣'],['K','♠'],['2','♦']];
  b.innerHTML=hand.map((c,i)=>card(c[0],c[1],40+i*100,250,0,'rc'+i)).join('')+
  chip('Pure sequence ✓','#2fa86b','#fff',34,170,'rg1')+chip('Set ✓','#2f7fd6','#fff',360,170,'rg2')+chip('Invalid · 12','#d63a3a','#fff',640,170,'rg3')+
  `<div class="abs" style="left:40px;top:30px;font:900 26px IN;color:#9fc4b6;letter-spacing:2px">POINTS RUMMY · POOL RUMMY</div>
   <div class="abs" id="rd" style="left:310px;top:480px;width:300px;height:100px;border-radius:26px;background:#e8743b;color:#fff;font:900 44px IN;display:flex;align-items:center;justify-content:center;opacity:0">Declare</div>`},
 tick(t){hideCursor();for(let i=0;i<8;i++){const e=el('rc'+i),k=eb(seg(t,.1+i*.09,.6+i*.09));e.style.opacity=k>0?1:0;e.style.transform=`translateY(${(1-k)*200}px) rotate(${(i-3.5)*1.5}deg)`}
  pop('rg1',t,1.1);pop('rg2',t,1.5);pop('rg3',t,1.9);pop('rd',t,2.6)}};

V.fair={title:'Server · Dice',
 build(b){b.innerHTML=`<div id="fd" class="abs" style="left:90px;top:200px"></div>
  <div class="abs" style="left:430px;top:90px;width:430px;height:130px;border-radius:26px;background:#17463a;border:2px solid #24604f;display:flex;align-items:center;gap:20px;padding:0 28px;font:900 34px IN;color:#e0b84a"><span style="font-size:60px">🛡</span>Server decides</div>
  <div class="abs mono" style="left:430px;top:260px;font:700 28px ui-monospace,Menlo,monospace;color:#9fc4b6;line-height:1.9" id="fl"></div>
  <div class="abs" id="ff" style="left:40px;top:560px;width:840px;text-align:center;font:800 34px IN;color:#9fe0b8;opacity:0">No client-side dice · no rigging</div>`},
 tick(t){hideCursor();const roll=t<1.4,face=roll?1+Math.floor(t*14)%6:6;
  const bounce=roll?Math.abs(Math.sin(t*7))*90:0;
  el('fd').innerHTML=dice(face,230,`position:relative;transform:translateY(${-bounce}px) rotate(${roll?t*500:0}deg)`);
  const rows=['roll 1 → 3','roll 2 → 5','roll 3 → 6'];
  el('fl').innerHTML=rows.map((r,i)=>`<div style="opacity:${seg(t,1.2+i*.35,1.5+i*.35)}">${r}</div>`).join('');
  el('ff').style.opacity=seg(t,2.6,3)}};

V.signup={title:'Sign up',light:true,
 build(b){b.innerHTML=`<div class="abs" style="left:60px;top:30px;font:900 44px IN;color:#14141a">Create account</div>
  <div class="abs" style="left:60px;top:130px;width:800px;height:96px;border-radius:20px;background:#f1efe9;border:2px solid #e2ddd2;font:700 32px IN;padding:28px;color:#14141a" id="se"></div>
  <div class="abs" style="left:60px;top:250px;width:800px;height:96px;border-radius:20px;background:#f1efe9;border:2px solid #e2ddd2;font:700 38px IN;padding:24px;color:#14141a;letter-spacing:4px" id="sp"></div>
  <div class="abs" id="sb" style="left:60px;top:380px;width:800px;height:110px;border-radius:24px;background:#0f2b24;color:#e0b84a;font:900 40px IN;display:flex;align-items:center;justify-content:center">Sign Up</div>
  <div class="abs" id="sk" style="left:60px;top:530px;width:800px;border-radius:24px;background:#e6f6ec;color:#17794a;font:800 32px IN;padding:26px;text-align:center;opacity:0">✓ Account created · welcome!</div>`},
 tick(t){cursor(t,[[0,780,600],[.4,400,180],[.5,400,180,true],[2.1,400,180],[2.3,400,300,true],[3.2,400,300],[3.5,400,435],[3.9,400,435,true]]);
  const pw='••••••••';el('se').textContent=typed('you@email.com',t,.6,9)+(t<2.2&&Math.floor(t*2)%2?'|':'');
  el('sp').textContent=typed(pw,t,2.4,9);
  const d=t>3.9;el('sb').style.transform=d?'scale(.97)':'none';pop('sk',t,4.1)}};

V.pro={title:'Wallet · Pro',light:true,
 build(b){b.innerHTML=`<div class="abs" style="left:60px;top:36px;width:800px;height:380px;border-radius:30px;background:#0f2b24;padding:44px;color:#fff">
   <div style="font:900 56px IN;color:#e0b84a">★ Table Kings Pro</div>
   <div style="font:700 34px/1.7 IN;margin-top:20px;color:#cfe3da">✓ Cash tables<br>✓ Your referral link<br>✓ One-time fee, never renews</div></div>
  <div class="abs" id="pb" style="left:60px;top:450px;width:800px;height:120px;border-radius:30px;background:#e8743b;color:#fff;font:900 46px IN;display:flex;align-items:center;justify-content:center">Upgrade to Pro</div>
  <div class="abs" id="pk" style="left:60px;top:600px;width:800px;text-align:center;font:900 42px IN;color:#17794a;opacity:0">You're Pro ✓</div>`},
 tick(t){cursor(t,[[0,760,640],[1.0,460,510],[1.5,460,510,true]]);const d=t>1.5;
  const b=el('pb');b.style.background=d?'#2fa86b':'#e8743b';b.textContent=d?'Pro active ✓':'Upgrade to Pro';pop('pk',t,1.8)}};

V.deposit={title:'Wallet · Deposit',
 build(b){b.innerHTML=`<div class="abs" style="left:40px;top:24px;font:900 26px IN;color:#9fc4b6;letter-spacing:2px">DEPOSIT USDT</div>
  <div class="abs" id="bal" style="right:40px;top:14px;font:900 52px IN;color:#e0b84a">$0.00</div>
  ${qr(40,90,270,'qrc')}
  <div class="abs" style="left:340px;top:100px;width:540px"><div style="font:700 26px IN;color:#9fc4b6">Your deposit address</div>
   <div class="mono" style="margin-top:12px;font:700 30px ui-monospace,Menlo,monospace;color:#fff;line-height:1.5;word-break:break-all">0x7a3F…c91E</div>
   <div id="cp" style="margin-top:22px;display:inline-block;background:#e0b84a;color:#14141a;border-radius:18px;padding:16px 32px;font:900 30px IN">Copy</div></div>
  <div class="abs" id="warn" style="left:40px;top:410px;width:840px;border-radius:24px;background:#5a1d1d;border:2px solid #d63a3a;color:#ffd6d6;font:800 32px/1.4 IN;padding:26px">⚠ BSC (BEP20) USDT only.<br>Other networks are not credited.</div>
  <div class="abs" id="cr" style="left:40px;top:590px;width:840px;border-radius:24px;background:#17463a;color:#9fe0b8;font:800 32px IN;padding:22px;text-align:center;opacity:0">Deposit credited 1:1 in dollars ✓</div>`},
 tick(t){cursor(t,[[0,760,560],[.8,500,265],[1.2,500,265,true]]);
  el('cp').textContent=t>1.2?'Copied ✓':'Copy';pop('warn',t,.3);
  const k=seg(t,2.6,3.4);el('bal').textContent='$'+(10*eo(k)).toFixed(2);pop('cr',t,3.4)}};

V.join={title:'Table · Waiting room',
 build(b){b.innerHTML=`<div class="abs" style="left:40px;top:24px;font:900 26px IN;color:#9fc4b6;letter-spacing:2px">$1 TABLE · 4 PLAYERS</div>
  ${[['#e03c3c','You'],['#2f7fd6','Ravi'],['#2fa86b','Sana'],['#e0b84a','Jilna']].map((p,i)=>`<div id="jp${i}" class="abs" style="left:${40+i*215}px;top:110px;width:190px;height:230px;border-radius:26px;background:#17463a;border:2px solid #24604f;text-align:center;padding-top:26px"><div style="width:100px;height:100px;border-radius:50%;background:${p[0]};margin:0 auto"></div><div style="font:800 30px IN;color:#fff;margin-top:18px">${p[1]}</div></div>`).join('')}
  <div class="abs" id="jc" style="left:40px;top:390px;width:840px;text-align:center;font:900 44px IN;color:#e0b84a"></div>
  <div class="abs" id="jb" style="left:40px;top:480px;width:840px;height:26px;border-radius:13px;background:#17463a"><div id="jf" style="height:100%;border-radius:13px;background:#e8743b;width:0"></div></div>
  <div class="abs" id="jg" style="left:40px;top:560px;width:840px;height:110px;border-radius:26px;background:#2fa86b;color:#fff;font:900 46px IN;display:flex;align-items:center;justify-content:center;opacity:0">Match starting!</div>`},
 tick(t){hideCursor();let n=1;[0,1,2,3].forEach(i=>{const k=i==0?1:seg(t,.5+i*.7,.9+i*.7);if(i>0&&k>=1)n++;const e=el('jp'+i);e.style.opacity=i==0?1:k;e.style.transform=`scale(${i==0?1:.7+.3*eb(k)})`});
  el('jc').textContent=`Waiting ${n}/4`;el('jf').style.width=(n/4*100)+'%';pop('jg',t,3.0)}};

V.withdraw={title:'Wallet · Withdraw',light:true,
 build(b){b.innerHTML=`<div class="abs" style="left:60px;top:30px;font:900 44px IN">Withdraw</div>
  <div class="abs" style="left:60px;top:120px;width:800px;height:96px;border-radius:20px;background:#f1efe9;border:2px solid #e2ddd2;font:700 36px IN;padding:26px" id="wa"></div>
  <div class="abs mono" style="left:60px;top:240px;width:800px;height:96px;border-radius:20px;background:#f1efe9;border:2px solid #e2ddd2;font:700 28px ui-monospace,Menlo,monospace;padding:30px" id="wd"></div>
  <div class="abs" id="wb" style="left:60px;top:370px;width:800px;height:110px;border-radius:24px;background:#0f2b24;color:#e0b84a;font:900 40px IN;display:flex;align-items:center;justify-content:center">Request withdrawal</div>
  <div class="abs" id="ws" style="left:60px;top:520px;width:800px;border-radius:24px;padding:26px;text-align:center;font:800 34px IN;background:#fff3e0;color:#b36200;opacity:0">Pending · reviewed by admin</div>`},
 tick(t){cursor(t,[[0,780,600],[.4,400,168],[.5,400,168,true],[1.8,400,168],[2.0,400,288,true],[3.2,400,288],[3.5,400,425],[3.9,400,425,true]]);
  el('wa').textContent='$'+typed('25.00',t,.6,6);el('wd').textContent=typed('0x9bC4…2dA7 (BSC)',t,2.1,10);
  const e=el('ws');e.style.opacity=seg(t,4.0,4.3);const paid=t>5.4;e.textContent=paid?'Paid ✓ on-chain tx recorded':'Pending · reviewed by admin';e.style.background=paid?'#e6f6ec':'#fff3e0';e.style.color=paid?'#17794a':'#b36200'}};

V.refer={title:'Profile · Refer & Earn',light:true,
 build(b){b.innerHTML=`<div class="abs" style="left:60px;top:30px;font:900 44px IN">Refer &amp; Earn</div>
  <div class="abs mono" style="left:60px;top:120px;width:800px;border-radius:22px;background:#f1efe9;border:2px solid #e2ddd2;padding:26px;font:700 28px/1.5 ui-monospace,Menlo,monospace;word-break:break-all">table-kings.onrender.com/login.html?ref=YOURCODE</div>
  <div class="abs" id="rb" style="left:60px;top:300px;width:380px;height:100px;border-radius:24px;background:#e8743b;color:#fff;font:900 38px IN;display:flex;align-items:center;justify-content:center">Copy link</div>
  <div class="abs" id="rbn" style="left:60px;top:450px;width:800px;border-radius:24px;background:#e6f6ec;color:#17794a;padding:28px;font:800 34px IN;text-align:center;opacity:0">🎉 RAHUL invited you to Table Kings</div>
  <div class="abs" style="left:60px;top:590px;width:800px;text-align:center;font:700 26px IN;color:#8a8a93;opacity:1" id="rn">Friend sees your name on the sign-up screen</div>`},
 tick(t){cursor(t,[[0,780,600],[.8,250,350],[1.2,250,350,true]]);
  el('rb').textContent=t>1.2?'Copied ✓':'Copy link';pop('rbn',t,1.8)}};

V.levels={title:'Referral levels',light:true,
 build(b){const n=(id,x,y,txt,bg,fg='#fff')=>`<div id="${id}" class="abs" style="left:${x}px;top:${y}px;width:190px;height:96px;border-radius:24px;background:${bg};color:${fg};font:900 30px IN;display:flex;align-items:center;justify-content:center;text-align:center">${txt}</div>`;
  b.innerHTML=`<svg class="abs" style="left:0;top:0" width="920" height="702"><g stroke="#cfc8ba" stroke-width="5" fill="none"><path d="M460 130 L240 250M460 130 L680 250M240 346 L140 460M240 346 L340 460M680 346 L680 460"/></g></svg>`+
  n('ly',365,34,'YOU ★','#0f2b24','#e0b84a')+n('l1a',145,250,'Level 1<br>Friend A','#e8743b')+n('l1b',585,250,'Level 1<br>Friend B','#e8743b')+
  n('l2a',45,460,'Level 2','#2f7fd6')+n('l2b',245,460,'Level 2','#2f7fd6')+n('l2c',585,460,'Level 2','#2f7fd6')+
  `<div class="abs" id="lnote" style="left:40px;top:600px;width:840px;text-align:center;font:800 28px IN;color:#8a8a93;opacity:0">Each level earns an admin-set % of the Pro fee · Pro uplines only</div>`},
 tick(t){hideCursor();[['ly',.1],['l1a',.7],['l1b',.9],['l2a',1.6],['l2b',1.8],['l2c',2.0]].forEach(([id,d])=>pop(id,t,d));pop('lnote',t,2.8)}};

V.earn={title:'Wallet · Referral rewards',light:true,
 build(b){b.innerHTML=`<div class="abs" style="left:60px;top:30px;font:900 44px IN">Referral earnings</div>
  <div class="abs" id="eb" style="left:60px;top:120px;width:800px;border-radius:30px;background:#0f2b24;color:#e0b84a;padding:40px;font:900 96px IN;text-align:center">$0.00</div>
  ${[0,1,2].map(i=>`<div id="er${i}" class="abs" style="left:60px;top:${340+i*110}px;width:800px;height:92px;border-radius:22px;background:#f1efe9;display:flex;justify-content:space-between;align-items:center;padding:0 30px;font:800 30px IN"><span>Level ${i<2?1:2} · friend joined Pro</span><span style="color:#17794a">+$${['1.00','1.00','0.25'][i]}</span></div>`).join('')}`},
 tick(t){hideCursor();const k=eo(seg(t,.6,2.4));el('eb').textContent='$'+(2.25*k).toFixed(2);[0,1,2].forEach(i=>pop('er'+i,t,.5+i*.7))}};

V.cta={title:'',
 build(b){b.innerHTML=''},
 tick(t){hideCursor()}};

/* ---------- reels ---------- */
const HANDLE='@tablekings',KEYWORD='PLAY';
const REELS={
 promo:{scenes:[
  {vis:'hook',label:'// table kings',head:'ലൂഡോ + *റമ്മി* ഒരേ ആപ്പിൽ',pose:'point'},
  {vis:'lobby',label:'// free play',head:'*ഫ്രീ* ആയി കളിക്കാം',pose:'idle'},
  {vis:'cash',label:'// cash tables',head:'*Pro* ആയാൽ Cash Tables',pose:'point'},
  {vis:'rummy',label:'// rummy',head:'*Points* & Pool Rummy',pose:'idle'},
  {vis:'fair',label:'// fair play',head:'ഓരോ roll-ഉം *server* തീരുമാനിക്കും',pose:'point'},
  {vis:'cta',cta:true,label:'// play now',head:'ഇന്ന് തന്നെ *കളിക്കൂ*',pose:'point'}]},
 guide:{scenes:[
  {vis:'hook',label:'// how to start',head:'5 steps-ൽ *Table Kings* തുടങ്ങാം',pose:'point'},
  {vis:'signup',label:'// step 1 - sign up',pill:'Step 1 - Account',head:'Email വെച്ച് *Sign up*',pose:'point'},
  {vis:'lobby',label:'// step 2 - play free',pill:'Step 2 - Free play',head:'ആദ്യം *ഫ്രീ* ആയി കളിക്കാം',pose:'idle'},
  {vis:'pro',label:'// step 3 - go pro',pill:'Step 3 - Pro',head:'ഒരു തവണ *Pro* എടുക്കൂ',pose:'point'},
  {vis:'deposit',label:'// step 4 - deposit',pill:'Step 4 - Wallet',head:'USDT *BEP20* ഡെപ്പോസിറ്റ്',pose:'point'},
  {vis:'join',label:'// step 5 - join a table',pill:'Step 5 - Play',head:'*Table* തിരഞ്ഞെടുത്ത് കളിക്കൂ',pose:'idle'},
  {vis:'withdraw',label:'// cash out',pill:'Bonus - Withdraw',head:'ജയിച്ചാൽ *Withdraw*',pose:'point'},
  {vis:'cta',cta:true,label:'// get started',head:'*Link* വേണോ?',pose:'point'}]},
 refer:{scenes:[
  {vis:'hook',label:'// refer & earn',head:'ഫ്രണ്ട്സിനെ കൊണ്ടുവന്ന് *earn* ചെയ്യാം',pose:'point'},
  {vis:'pro',label:'// step 1',pill:'Step 1 - Go Pro',head:'*Pro* ആകൂ, link കിട്ടും',pose:'point'},
  {vis:'refer',label:'// step 2 - share',pill:'Step 2 - Share',head:'*Link* ഷെയർ ചെയ്യൂ',pose:'idle'},
  {vis:'levels',label:'// step 3 - levels',pill:'Step 3 - Levels',head:'ഓരോ *level*-ലും commission',pose:'point'},
  {vis:'earn',label:'// step 4 - track',pill:'Step 4 - Earnings',head:'wallet-ൽ *കാണാം*',pose:'idle'},
  {vis:'cta',cta:true,label:'// join the crew',head:'*Pro* ആകാൻ ഒരുങ്ങൂ',pose:'point'}]}
};

/* ---------- engine ---------- */
const R={reel:null,cfg:{},starts:[],durs:[],total:0,cur:-1,built:-1};
R.setup=(name,cfg)=>{R.reel=REELS[name];R.cfg=cfg||{};
  R.durs=R.reel.scenes.map((s,i)=>(cfg.durs&&cfg.durs[i])||5.5);
  let a=0;R.starts=R.durs.map(d=>{const s=a;a+=d;return s});R.total=a;R.cur=-1;
  if(cfg.handle)window.HANDLE_=cfg.handle;if(cfg.keyword)window.KEYWORD_=cfg.keyword;
  return R.total};
function buildHead(sc,dur){const h=el('head');h.innerHTML='';
  const words=sc.head.split(' ');words.forEach((w,i)=>{const s=document.createElement('span');s.className='w';
    if(w.includes('*'))s.innerHTML='<b>'+w.replace(/\*/g,'')+'</b>';else s.textContent=w;h.appendChild(s)});
  R._step=Math.min(.3,(dur*.55)/words.length)}
function buildCta(b){const hd=window.HANDLE_||HANDLE,kw=window.KEYWORD_||KEYWORD;
  b.innerHTML=`<div class="abs" style="left:0;right:0;top:0;bottom:0;background:#f6f3ee"></div>
   <div class="abs" style="left:270px;top:20px;width:380px;height:640px;border-radius:56px;background:#14141a;padding:14px;box-shadow:0 30px 60px rgba(0,0,0,.3)" id="ph"><div style="width:100%;height:100%;border-radius:44px;background:#0f2b24;position:relative;overflow:hidden"><img src="assets/logo.png" style="position:absolute;left:115px;top:70px;width:140px;border-radius:32px"><div style="position:absolute;left:0;right:0;top:240px;text-align:center;font:900 40px IN;color:#e0b84a">TABLE KINGS</div><div style="position:absolute;left:30px;right:30px;top:320px;height:80px;border-radius:20px;background:#17463a"></div><div style="position:absolute;left:30px;right:30px;top:420px;height:80px;border-radius:20px;background:#17463a"></div><div style="position:absolute;left:30px;right:30px;top:520px;height:60px;border-radius:20px;background:#e0b84a"></div></div></div>
   <div class="pillb" id="cp1" style="left:30px;top:90px;background:#e8743b;color:#fff;transform:rotate(-6deg)">FREE to play</div>
   <div class="pillb" id="cp2" style="right:20px;top:230px;background:#fff;color:#14141a;box-shadow:0 8px 24px rgba(0,0,0,.12);transform:rotate(5deg)">Ludo + Rummy</div>
   <div class="pillb" id="cp3" style="left:40px;top:560px;background:#14141a;color:#fff;font-size:36px">Follow ${hd}</div>
   <div class="pillb" id="cp4" style="right:30px;top:560px;background:#e8743b;color:#fff;font-size:36px">Comment ${kw}</div>`}
R.frame=t=>{
  t=clamp(t,0,R.total-.001);let i=0;while(i+1<R.starts.length&&t>=R.starts[i+1])i++;
  const sc=R.reel.scenes[i],lt=t-R.starts[i],dur=R.durs[i];
  if(R.built!==i){R.built=i;el('label').textContent=sc.label;buildHead(sc,dur);
    const p=el('pill');p.style.display=sc.pill?'flex':'none';if(sc.pill)p.lastChild.textContent=sc.pill;
    const v=V[sc.vis];el('wtitle').textContent=v.title;el('win').className=v.light?'light':'';
    const body=el('wbody');if(sc.cta){buildCta(body);el('win').className='light'}else v.build(body)}
  el('handle').textContent=window.HANDLE_||HANDLE;
  // headline words
  [...el('head').children].forEach((w,k)=>{const q=eb(seg(lt,.1+k*R._step,.1+k*R._step+.35));w.style.opacity=clamp(q,0,1);w.style.transform=`translateY(${(1-clamp(q,0,1.1))*34}px)`});
  el('label').style.opacity=seg(lt,0,.25);
  const pill=el('pill');pill.style.opacity=seg(lt,.05,.3);
  // window entrance / exit
  const win=el('win'),ein=eo(seg(lt,0,.45)),eout=seg(lt,dur-.18,dur);
  win.style.opacity=ein*(1-eout*.6);win.style.transform=`translateY(${(1-ein)*90+eout*-10}px)`;
  if(sc.cta){const b=el('wbody');[['cp1',.3],['cp2',.6],['cp3',1.1],['cp4',1.5]].forEach(([id,d])=>{const e=el(id),k=eb(seg(lt,d,d+.4));e.style.opacity=clamp(k,0,1);e.style.transform=(e.style.transform.match(/rotate\([^)]*\)/)||[''])[0]+` scale(${.5+.5*clamp(k,0,1.1)})`});
    hideCursor();const ph=el('ph');ph.style.transform=`translateY(${(1-eo(seg(lt,0,.5)))*60}px)`}
  else V[sc.vis].tick(lt);
  // mascot
  const speak=lt<dur-.4,bob=Math.sin(t*3.2)*6;el('mbob').style.transform=`translateY(${bob}px)`;
  const point=sc.pose==='point';el('armR').style.transform=point?`rotate(${-130+Math.sin(t*5)*8}deg)`:`rotate(${Math.sin(t*2)*4}deg)`;
  const open=speak&&Math.sin(t*16)>0;el('mouth').setAttribute('d',open?'M98 122 Q115 150 132 122 Q115 128 98 122Z':'M98 124 Q115 140 132 124');
  el('mouth').setAttribute('fill',open?'#7a2a2a':'none');
  const blink=(t%3.2)<.12;el('eyes').style.transform=blink?'scaleY(.1)':'none';el('eyes').style.transformOrigin='115px 100px';
};
window.R=R;
