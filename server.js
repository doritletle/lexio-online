const express=require("express"),http=require("http"),crypto=require("crypto");
const {Server}=require("socket.io");
const app=express(),server=http.createServer(app),io=new Server(server);
const PORT=Number(process.env.PORT)||3000, TURN=30, SUITS=["cloud","star","moon","sun"];
app.get("/health",(_,r)=>r.json({ok:true})); app.use(express.static("public"));
const rooms=new Map();
const rand=n=>crypto.randomInt(n);
const code=()=>{let s;do{s=Array.from({length:6},()=>"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[rand(32)]).join("")}while(rooms.has(s));return s};
const rank=n=>n===1?14:n===2?15:n;
const cmpTile=(a,b)=>rank(a.num)-rank(b.num)||a.suit-b.suit;
const keyCmp=(a,b)=>{for(let i=0;i<Math.max(a.length,b.length);i++){let d=(a[i]||0)-(b[i]||0);if(d)return d}return 0};
function combo(cards){
 const n=cards.length;if(![1,2,3,5].includes(n))return null;
 const sorted=[...cards].sort(cmpTile),freq=new Map();cards.forEach(c=>freq.set(c.num,(freq.get(c.num)||0)+1));
 if(n===1)return {size:1,type:"single",label:"싱글",cat:0,key:[rank(sorted[0].num),sorted[0].suit]};
 if(n===2){if(freq.size!==1)return null;let c=sorted[1];return {size:2,type:"pair",label:"페어",cat:0,key:[rank(c.num),c.suit]}}
 if(n===3){if(freq.size!==1)return null;return {size:3,type:"triple",label:"트리플",cat:0,key:[rank(sorted[0].num)]}}
 const flush=cards.every(c=>c.suit===cards[0].suit);
 const nums=[...freq.keys()];
 const vals=nums.map(rank).sort((a,b)=>a-b);
 const straight=nums.length===5&&vals.every((v,i)=>!i||v===vals[i-1]+1);
 const groups=[...freq.entries()].sort((a,b)=>b[1]-a[1]||rank(b[0])-rank(a[0]));
 const top=[...cards].sort((a,b)=>rank(a.num)-rank(b.num)||a.suit-b.suit).at(-1);
 let type,cat,key;
 if(straight&&flush){type="straightFlush";cat=5;key=[rank(top.num),top.suit]}
 else if(groups[0][1]===4){type="fourKind";cat=4;key=[rank(groups[0][0]),rank(groups[1][0])]}
 else if(groups[0][1]===3&&groups[1][1]===2){type="fullHouse";cat=3;key=[rank(groups[0][0]),rank(groups[1][0])]}
 else if(flush){type="flush";cat=2;key=cards.map(c=>[rank(c.num),c.suit]).sort((a,b)=>b[0]-a[0]||b[1]-a[1]).flat()}
 else if(straight){type="straight";cat=1;key=[rank(top.num),top.suit]}
 else return null;
 const labels={straight:"스트레이트",flush:"플러시",fullHouse:"풀하우스",fourKind:"포카드",straightFlush:"스트레이트 플러시"};
 return {size:5,type,label:labels[type],cat,key};
}
function beats(a,b){if(!b)return true;if(a.size!==b.size)return false;if(a.size===5&&a.cat!==b.cat)return a.cat>b.cat;return keyCmp(a.key,b.key)>0}
function deck(){let d=[];for(let s=0;s<4;s++)for(let n=1;n<=13;n++)d.push({id:`${s}-${n}`,suit:s,num:n});for(let i=d.length-1;i>0;i--){let j=rand(i+1);[d[i],d[j]]=[d[j],d[i]]}return d}
function combosOf(hand){
 const out=[]; const add=arr=>{const c=combo(arr);if(c)out.push({cards:arr,combo:c})};
 hand.forEach(c=>add([c]));
 for(let i=0;i<hand.length;i++)for(let j=i+1;j<hand.length;j++)add([hand[i],hand[j]]);
 for(let i=0;i<hand.length;i++)for(let j=i+1;j<hand.length;j++)for(let k=j+1;k<hand.length;k++)add([hand[i],hand[j],hand[k]]);
 const rec=(start,arr)=>{if(arr.length===5){add(arr);return}for(let i=start;i<hand.length-(5-arr.length)+1;i++)rec(i+1,[...arr,hand[i]])};
 rec(0,[]);
 return out;
}
function minGroups(hand){
 const cs=combosOf(hand),n=hand.length,byFirst=Array.from({length:n},()=>[]);
 const idx=new Map(hand.map((c,i)=>[c.id,i]));
 for(const item of cs){let mask=0;item.cards.forEach(c=>mask|=1<<idx.get(c.id));for(let i=0;i<n;i++)if(mask>>i&1)byFirst[i].push({mask,size:item.cards.length})}
 const memo=new Map();
 function solve(mask){if(!mask)return 0;if(memo.has(mask))return memo.get(mask);let i=0;while(!(mask>>i&1))i++;let best=99;
 for(const c of byFirst[i])if((mask&c.mask)===c.mask)best=Math.min(best,1+solve(mask^c.mask));
 memo.set(mask,best);return best}
 return solve((1<<n)-1);
}
function aiChoose(room,id){
 const g=room.game,hand=g.hands.get(id)||[],prev=g.last;
 const legal=combosOf(hand).filter(x=>!prev||beats(x.combo,prev.combo));
 const opponents=g.order.filter(x=>x!==id).map(x=>({id:x,left:g.hands.get(x)?.length||0}));
 if(!legal.length)return null;
 const level=room.aiLevel||"normal";
 if(level==="easy")return legal[rand(legal.length)];
 if(level==="normal"){
   return legal.sort((a,b)=>a.cards.length-b.cards.length||keyCmp(a.combo.key,b.combo.key))[0];
 }
 if(level==="hard"){
   return legal.sort((a,b)=>{
     const urgentA=opponents.some(o=>o.left<=2)?(a.cards.length===5?0:1):0;
     const urgentB=opponents.some(o=>o.left<=2)?(b.cards.length===5?0:1):0;
     return urgentA-urgentB || b.cards.length-a.cards.length || keyCmp(a.combo.key,b.combo.key);
   })[0];
 }
 // Very hard: exact minimum number of legal groups needed to partition the hand.
 const baseMin=minGroups(hand);
 const lastActor=g.last?.playerId;
 const threatened=opponents.some(o=>o.left<=2);
 const ranked=legal.map(x=>{
   const rest=hand.filter(c=>!x.cards.some(t=>t.id===c.id));
   const groups=minGroups(rest);
   const strength=x.combo.size===5?x.combo.cat*100+rank(x.combo.key[0]||0):rank(x.combo.key[0]||0);
   const savesHigh=x.cards.reduce((v,c)=>v+rank(c.num),0);
   return {...x,groups,strength,savesHigh,progress:baseMin-groups};
 }).sort((a,b)=>{
   if(threatened&&a.cards.length!==b.cards.length)return b.cards.length-a.cards.length;
   return a.groups-b.groups || a.cards.length-b.cards.length || a.strength-b.strength;
 });
 // Strategic pass: preserve a strong control if an opponent is not close to finishing and another player led.
 if(prev&&lastActor!==id&&!threatened&&rand(100)<18)return null;
 return ranked[0];
}
function publicRoom(r){return {code:r.code,started:r.started,aiLevel:r.aiLevel,players:[...r.players.values()].map(p=>({id:p.id,name:p.name,ready:p.ready,host:p.host,bot:p.bot}))}}
function updateRoom(r){io.to(r.code).emit("room:update",publicRoom(r))}
function stopClock(g){if(g?.timer)clearInterval(g.timer);if(g)g.timer=null}
function gameState(r,id){
 const g=r.game;
 return {code:r.code,players:g.order.map(pid=>({id:pid,name:r.players.get(pid)?.name||"AI",tiles:g.hands.get(pid)?.length||0,bot:!!r.players.get(pid)?.bot,score:r.scores.get(pid)||0})),
 hand:g.hands.get(id)||[],current:g.order[g.turn],last:g.last?{playerId:g.last.playerId,name:r.players.get(g.last.playerId)?.name||"AI",cards:g.last.cards,combo:g.last.combo}:null,
 passes:[...g.passes],deadline:g.deadline,over:g.over,ranking:g.ranking||[],aiLevel:r.aiLevel};
}
function pushStates(r){for(const id of r.game.order)if(!id.startsWith("BOT_"))io.to(id).emit("game:state",gameState(r,id))}
function nextTurn(r){const g=r.game;if(g.over)return;g.turn=(g.turn+1)%g.order.length;beginClock(r);pushStates(r);maybeAI(r)}
function beginClock(r){
 const g=r.game;stopClock(g);g.deadline=Date.now()+TURN*1000;
 g.timer=setInterval(()=>{
   if(g.over)return stopClock(g);
   io.to(r.code).emit("game:tick",{deadline:g.deadline});
   if(Date.now()>=g.deadline){
     const id=g.order[g.turn];
     if(r.players.get(id)?.bot){runAI(r);return}
     if(g.last&&g.last.playerId!==id)doPass(r,id,true);
     else {const h=g.hands.get(id)||[];if(h.length)doPlay(r,id,[h.slice().sort(cmpTile)[0].id],true)}
   }
 },500);
}
function endRound(r,winner){
 const g=r.game;g.over=true;stopClock(g);
 const rest=g.order.filter(id=>id!==winner).map(id=>({id,left:g.hands.get(id)?.length||0})).sort((a,b)=>a.left-b.left);
 const ranking=[{id:winner,left:0},...rest];g.ranking=ranking.map((x,i)=>({id:x.id,name:r.players.get(x.id)?.name||"AI",place:i+1,remaining:x.left}));
 const total=rest.reduce((s,x)=>s+x.left,0);
 r.scores.set(winner,(r.scores.get(winner)||0)+total);
 for(const x of rest)r.scores.set(x.id,(r.scores.get(x.id)||0)-x.left);
 io.to(r.code).emit("game:round-over",{ranking:g.ranking,scores:g.order.map(id=>({name:r.players.get(id)?.name||"AI",score:r.scores.get(id)||0}))});
 pushStates(r);
}
function doPlay(r,id,ids,timed=false){
 const g=r.game;if(g.over||g.order[g.turn]!==id)return {ok:false,error:"지금은 네 차례가 아니야."};
 const h=g.hands.get(id)||[];if(!Array.isArray(ids)||![1,2,3,5].includes(ids.length)||new Set(ids).size!==ids.length)return {ok:false,error:"타일은 1·2·3·5개 조합으로 내야 해."};
 const cards=ids.map(x=>h.find(c=>c.id===x));if(cards.some(x=>!x))return {ok:false,error:"선택한 타일을 찾을 수 없어."};
 const c=combo(cards);if(!c)return {ok:false,error:"유효한 족보가 아니야."};
 if(g.last&&!beats(c,g.last.combo))return {ok:false,error:"이전 조합보다 높은 조합을 내야 해."};
 g.hands.set(id,h.filter(x=>!ids.includes(x.id)));g.last={playerId:id,cards,combo:c};g.passes.clear();
 io.to(r.code).emit("game:played",{playerName:r.players.get(id)?.name||"AI",cards,combo:c,timed});
 if(!g.hands.get(id).length){endRound(r,id);return {ok:true}}
 nextTurn(r);return {ok:true};
}
function doPass(r,id,timed=false){
 const g=r.game;if(g.over||g.order[g.turn]!==id)return {ok:false,error:"지금은 네 차례가 아니야."};
 if(!g.last||g.last.playerId===id)return {ok:false,error:"선 상태에서는 패스할 수 없어."};
 g.passes.add(id);io.to(r.code).emit("game:passed",{playerName:r.players.get(id)?.name||"AI",timed});
 const others=g.order.filter(x=>x!==g.last.playerId);
 if(others.every(x=>g.passes.has(x))){
   g.turn=g.order.indexOf(g.last.playerId);g.last=null;g.passes.clear();beginClock(r);pushStates(r);maybeAI(r);
 }else nextTurn(r);
 return {ok:true};
}
function maybeAI(r){const g=r.game;if(g.over)return;const id=g.order[g.turn];if(r.players.get(id)?.bot)setTimeout(()=>{if(!g.over&&g.order[g.turn]===id)runAI(r)},900+rand(900))}
function runAI(r){
 const g=r.game,id=g.order[g.turn],p=r.players.get(id);if(!p?.bot||g.over)return;
 const move=aiChoose(r,id);
 if(move)doPlay(r,id,move.cards.map(c=>c.id));
 else if(g.last&&g.last.playerId!==id)doPass(r,id);
 else {const h=g.hands.get(id)||[];if(h.length)doPlay(r,id,[h.slice().sort(cmpTile)[0].id],true)}
}
function startGame(r){
 const humans=[...r.players.values()].filter(p=>!p.bot);
 if(!humans.length)return {ok:false,error:"최소 한 명의 사람이 방에 있어야 해."};
 for(const p of humans)if(!p.ready)return {ok:false,error:"모든 사람 플레이어가 준비해야 해."};
 for(let i=0;i<4-humans.length;i++){const id=`BOT_${crypto.randomUUID()}`;r.players.set(id,{id,name:["렉시오 AI","전략 AI","타일 AI"][i%3],ready:true,host:false,bot:true})}
 const order=[...r.players.keys()],d=deck(),hands=new Map();
 order.forEach((id,i)=>hands.set(id,d.slice(i*13,(i+1)*13).sort(cmpTile)));
 let lead=order.find(id=>hands.get(id).some(c=>c.num===3&&c.suit===0));if(!lead)lead=order[0];
 r.game={order,hands,turn:order.indexOf(lead),last:null,passes:new Set(),over:false,deadline:0,timer:null,ranking:[]};
 r.started=true;pushStates(r);beginClock(r);maybeAI(r);updateRoom(r);
 return {ok:true};
}
function leave(socket){
 const roomId=socket.data.room;if(!roomId)return;socket.data.room=null;socket.leave(roomId);
 const r=rooms.get(roomId);if(!r)return;
 const p=r.players.get(socket.id);if(!p)return;
 if(r.started&&r.game&&!r.game.over){
   // Keep the player's hand in the round and let an AI take over the seat.
   p.bot=true;p.name=p.name+" (AI 대체)";p.ready=true;
   maybeAI(r);
 }else r.players.delete(socket.id);
 if(![...r.players.values()].some(x=>x.host)){const next=[...r.players.values()].find(x=>!x.bot);if(next)next.host=true}
 if(!r.players.size){stopClock(r.game);rooms.delete(roomId)}else{updateRoom(r);if(r.game)pushStates(r)}
}
io.on("connection",s=>{
 s.on("room:create",({name,aiLevel}={},cb=()=>{})=>{
   leave(s);const c=code(),r={code:c,players:new Map(),started:false,game:null,aiLevel:["easy","normal","hard","expert"].includes(aiLevel)?aiLevel:"normal",scores:new Map()};
   r.players.set(s.id,{id:s.id,name:String(name||"플레이어").slice(0,12),ready:true,host:true,bot:false});r.scores.set(s.id,0);rooms.set(c,r);s.join(c);s.data.room=c;cb({ok:true,room:publicRoom(r)});updateRoom(r);
 });
 s.on("room:join",({code:c,name}={},cb=()=>{})=>{
   const r=rooms.get(String(c||"").toUpperCase());if(!r)return cb({ok:false,error:"초대 코드를 찾을 수 없어."});
   if(r.started)return cb({ok:false,error:"이미 게임이 시작된 방이야."});
   if(r.players.size>=4)return cb({ok:false,error:"방이 가득 찼어."});
   leave(s);r.players.set(s.id,{id:s.id,name:String(name||"플레이어").slice(0,12),ready:false,host:false,bot:false});r.scores.set(s.id,0);s.join(r.code);s.data.room=r.code;cb({ok:true,room:publicRoom(r)});updateRoom(r);
 });
 s.on("room:set-ai",level=>{const r=rooms.get(s.data.room);if(!r||r.started||!r.players.get(s.id)?.host)return;if(["easy","normal","hard","expert"].includes(level))r.aiLevel=level;updateRoom(r)});
 s.on("player:ready",(v,cb=()=>{})=>{const r=rooms.get(s.data.room),p=r?.players.get(s.id);if(!p||r.started)return cb({ok:false});p.ready=!!v;updateRoom(r);cb({ok:true})});
 s.on("room:start",cb=>{const r=rooms.get(s.data.room);if(!r)return cb({ok:false,error:"방을 찾을 수 없어."});if(!r.players.get(s.id)?.host)return cb({ok:false,error:"방장만 시작할 수 있어."});cb(startGame(r))});
 s.on("game:play",(ids,cb=()=>{})=>{const r=rooms.get(s.data.room);cb(r?doPlay(r,s.id,ids):{ok:false,error:"방을 찾을 수 없어."})});
 s.on("game:pass",cb=>{const r=rooms.get(s.data.room);cb(r?doPass(r,s.id):{ok:false,error:"방을 찾을 수 없어."})});
 s.on("disconnect",()=>leave(s));
});
server.listen(PORT,"0.0.0.0",()=>console.log(`Lexio server listening on 0.0.0.0:${PORT}`));
