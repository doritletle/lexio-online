const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 3000;

app.get("/health", (_req,res) => res.json({ok:true}));
app.use(express.static("public"));

const rooms = new Map();
const SUITS = ["☁","★","☾","☀"];
const SUIT_POWER = {"☁":1,"★":2,"☾":3,"☀":4};
const HAND_NAMES = ["패스","싱글","페어","트리플","스트레이트","플러시","풀하우스","포카드","스트레이트 플러시"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randId = () => crypto.randomBytes(8).toString("hex");
const makeCode = () => Array.from({length:6},()=>CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join("");
const power=n=>n<=2?n+13:n;
const sortNum = (a,b)=>power(a.n)-power(b.n) || SUIT_POWER[a.s]-SUIT_POWER[b.s];
const sortSuit = (a,b)=>SUIT_POWER[a.s]-SUIT_POWER[b.s] || power(a.n)-power(b.n);
const tileKey = t => `${t.s}${t.n}`;

function publicRoom(r) {
  return {code:r.code, started:r.started, hostId:r.hostId, rounds:r.rounds, round:r.round,
    aiDifficulty:r.aiDifficulty, players:[...r.players.values()].map(p=>({id:p.id,name:p.name,ready:p.ready,host:p.host,bot:p.bot,coins:p.coins}))};
}
function broadcastRoom(r){io.to(r.code).emit("room:update",publicRoom(r));}
function emitStates(r){
  for(const p of r.players.values()) if(!p.bot && p.socketId) {
    io.to(p.socketId).emit("game:state", playerState(r,p));
  }
}
function playerState(r,p){
  return {code:r.code,round:r.round,rounds:r.rounds,turnId:r.turnId,turnSeconds:r.turnSeconds,deadline:r.deadline,
    trick:r.trick?{owner:r.trick.owner,name:r.trick.name,combo:r.trick.combo}:null,
    passed:[...r.passed],players:[...r.players.values()].map(x=>({id:x.id,name:x.name,bot:x.bot,coins:x.coins,remaining:x.hand.length,finished:x.finished})),
    hand:p.hand,coins:p.coins,roundResults:r.roundResults||[],started:r.started,roundOver:r.roundOver,gameOver:r.gameOver};
}
function notifyStates(r){
  emitStates(r);
  io.to(r.code).emit("game:public", {round:r.round,rounds:r.rounds,turnId:r.turnId,
    trick:r.trick?{owner:r.trick.owner,name:r.trick.name,combo:r.trick.combo}:null,
    passed:[...r.passed],players:[...r.players.values()].map(x=>({id:x.id,name:x.name,bot:x.bot,coins:x.coins,remaining:x.hand.length,finished:x.finished})),
    roundOver:r.roundOver,gameOver:r.gameOver,roundResults:r.roundResults||[]});
}
function createDeck(){
  const max = 13;
  const deck=[];
  for(const s of SUITS) for(let n=1;n<=max;n++) deck.push({s,n,id:`${s}${n}`});
  for(let i=deck.length-1;i>0;i--){const j=crypto.randomInt(i+1);[deck[i],deck[j]]=[deck[j],deck[i]];}
  return deck;
}
function evaluate(cards){
  if(!Array.isArray(cards)||cards.length<1||cards.length>5) return null;
  const a=[...cards].sort(sortNum), nums=a.map(t=>t.n), suits=a.map(t=>t.s);
  const counts={}; nums.forEach(n=>counts[n]=(counts[n]||0)+1);
  const groups=Object.entries(counts).map(([n,c])=>({n:Number(n),c})).sort((x,y)=>y.c-x.c||y.n-x.n);
  const flush=suits.every(s=>s===suits[0]);
  const unique=[...new Set(nums.map(power))].sort((x,y)=>x-y);
  const straight=unique.length===5 && !nums.includes(2) && unique.every((n,i)=>i===0||n===unique[i-1]+1);
  let rank=0, tie=[];
  const ordered=[...a].sort((x,y)=>power(y.n)-power(x.n)||SUIT_POWER[y.s]-SUIT_POWER[x.s]);
  const numbers=ordered.map(t=>power(t.n)), symbols=ordered.map(t=>SUIT_POWER[t.s]);
  if(cards.length===1)rank=1;
  else if(cards.length===2&&groups[0].c===2)rank=2;
  else if(cards.length===3&&groups[0].c===3)rank=3;
  else if(cards.length===5&&straight&&flush)rank=8;
  else if(cards.length===5&&groups[0].c===4)rank=7;
  else if(cards.length===5&&groups[0].c===3&&groups[1].c===2)rank=6;
  else if(cards.length===5&&flush)rank=5;
  else if(cards.length===5&&straight)rank=4;
  if(!rank)return null;
  if(rank===3||rank===6||rank===7)tie=[power(groups[0].n)];
  else if(rank===4)tie=[numbers[0],symbols[0]];
  else tie=[...numbers,...symbols];
  return {rank,tie,name:HAND_NAMES[rank],combo:a.map(t=>({s:t.s,n:t.n}))};
}
function compareEval(a,b){
  if(!a) return -1;if(!b)return 1;
  if(a.rank!==b.rank)return a.rank-b.rank;
  for(let i=0;i<Math.max(a.tie.length,b.tie.length);i++){
    const d=(a.tie[i]||0)-(b.tie[i]||0);if(d)return d;
  }
  return 0;
}
function sameLengthBeats(cards,trick){
  const e=evaluate(cards); if(!e||!trick||cards.length!==trick.combo.length)return false;
  return compareEval(e,trick)>0;
}
function nextActive(r,fromId){
  const arr=[...r.players.values()].filter(p=>!p.finished);
  if(!arr.length)return null;
  let i=arr.findIndex(p=>p.id===fromId);
  for(let k=1;k<=r.players.size;k++){
    const p=[...r.players.values()][(i+k+r.players.size)%r.players.size];
    if(p&&!p.finished&&!r.passed.has(p.id)&&p.id!==r.trick?.owner)return p.id;
  }
  return null;
}
function stopTimer(r){if(r.timer){clearTimeout(r.timer);r.timer=null;}}
function startTimer(r){
  stopTimer(r);r.turnSeconds=30;r.deadline=Date.now()+30000;
  r.timer=setTimeout(()=>{if(r.started&&!r.roundOver) {if(r.trick)doPass(r,r.turnId,true);else {const p=r.players.get(r.turnId);if(p?.hand.length)doPlay(r,p.id,[p.hand.sort(sortNum)[0].id]);}}},30000);
}
function startTrickTurn(r, id){
  r.turnId=id;
  if(!r.turnId){endRound(r,null);return;}
  startTimer(r);notifyStates(r);
  const p=r.players.get(id);
  if(p?.bot) setTimeout(()=>botMove(r,p),650);
}
function endRound(r,winnerId){
  if(r.roundOver)return;
  stopTimer(r);r.roundOver=true;
  const winner=r.players.get(winnerId);
  const others=[...r.players.values()].filter(p=>p.id!==winnerId)
    .sort((a,b)=>a.hand.length-b.hand.length);
  const ranked=winner?[winner,...others]:others;
  const loss = p => p.hand.length * 2 ** p.hand.filter(t=>t.n===2).length;
  const second=others.filter(p=>p.hand.length===others[0]?.hand.length);
  const allTiedSecond=Boolean(winner)&&others.length===3&&second.length===3;
  const twoTiedSecond=Boolean(winner)&&others.length===3&&second.length===2;
  const allLose=allTiedSecond||twoTiedSecond;
  const totalRemaining=others.filter(p=>allLose||!second.includes(p)).reduce((sum,p)=>sum+loss(p),0);
  const secondReward=allLose?0:Math.floor(totalRemaining/4/Math.max(1,second.length));
  const extraPenalty = p => loss(p)-p.hand.length;
  const extraTotal = allLose?0:second.reduce((sum,p)=>sum+extraPenalty(p),0);
  const results=ranked.map((p,i)=>{
    const delta=i===0?totalRemaining-secondReward*second.length+extraTotal:!allLose&&second.includes(p)?secondReward-extraPenalty(p):-loss(p);
    const place=i===0?1:twoTiedSecond?(second.includes(p)?3:4):2+others.filter(x=>x.hand.length<p.hand.length).length;
    const before=p.coins;
    const penalty=i!==0&&!allLose&&second.includes(p)?extraPenalty(p):0;
    p.coins+=delta;
    p.finished=true;p.finishOrder=i;
    return {id:p.id,name:p.name,place,delta,coins:p.coins,before,base: i===0?delta-extraTotal:delta+penalty,extra:i===0?extraTotal:-penalty,twos:p.hand.filter(t=>t.n===2).length,remaining:p.hand.length,multiplier:2**p.hand.filter(t=>t.n===2).length};
  });
  r.roundResults=results;
  r.roundScores.push(results);
  if(r.round>=r.rounds)r.gameOver=true;
  notifyStates(r);
  if(!r.gameOver){
    r.nextReady=new Set([...r.players.values()].filter(p=>p.bot).map(p=>p.id));
    io.to(r.code).emit("game:round-over",{round:r.round,results,gameOver:false,ready:[...r.nextReady]});
    return;
  }
  io.to(r.code).emit("game:round-over",{round:r.round,results,gameOver:r.gameOver,final:[...r.players.values()].sort((a,b)=>b.coins-a.coins).map(p=>({name:p.name,coins:p.coins,place:1+[...r.players.values()].filter(q=>q.coins>p.coins).length}))});
}
function beginRound(r){
  stopTimer(r);r.roundOver=false;r.publicPlayed=[];r.trick=null;r.passed=new Set();r.finishOrder=0;r.roundResults=[];r.nextReady=new Set();
  const active=[...r.players.values()];
  if(active.length!==4) throw new Error("Four players required");
  const deck=createDeck();
  active.forEach(p=>{p.hand=[];p.finished=false;p.finishOrder=null;});
  deck.forEach((tile,i)=>active[i%active.length].hand.push(tile));
  const starter=active.reduce((best,p)=>p.hand.some(t=>t.n===3&&t.s==="☁")?p:best,active[0]);
  r.turnId=starter.id;r.started=true;
  io.to(r.code).emit("game:round-started",{round:r.round,rounds:r.rounds,first:starter.name});
  startTrickTurn(r,starter.id);
}
function doPass(r,id,automatic=false){
  if(!r.started||r.roundOver||r.turnId!==id||!r.trick)return;
  stopTimer(r);r.passed.add(id);
  const active=[...r.players.values()].filter(p=>!p.finished);
  const canPlay=active.filter(p=>!r.passed.has(p.id));
  io.to(r.code).emit("game:pass",{player:r.players.get(id)?.name,automatic});
  if(canPlay.length===0||canPlay.every(p=>p.id===r.trick?.owner)){
    const owner=r.trick?.owner;
    r.passed.clear();r.trick=null;
    const lead=owner&&r.players.get(owner)&&!r.players.get(owner).finished?owner:active[0]?.id;
    io.to(r.code).emit("game:trick-cleared",{message:"새로운 제출 차례입니다."});
    startTrickTurn(r,lead);
  }else{
    startTrickTurn(r,nextActive(r,id));
  }
}
function doPlay(r,id,ids){
  if(!r.started||r.roundOver||r.turnId!==id)return {ok:false,error:"현재 본인의 차례가 아닙니다."};
  const p=r.players.get(id);if(!p)return {ok:false,error:"플레이어를 찾을 수 없습니다."};
  const cards=(ids||[]).map(x=>p.hand.find(t=>t.id===x)).filter(Boolean);
  if(new Set(ids||[]).size!==(ids||[]).length||cards.length!==(ids||[]).length||!cards.length)return {ok:false,error:"제출할 타일을 선택해야 합니다."};
  const e=evaluate(cards);if(!e)return {ok:false,error:"유효한 족보가 아닙니다."};
  if(r.trick&&!sameLengthBeats(cards,r.trick))return {ok:false,error:"현재 제출된 패와 같은 수의 타일로 더 높은 족보를 제출해야 합니다."};
  stopTimer(r);const keys=new Set(cards.map(t=>t.id));p.hand=p.hand.filter(t=>!keys.has(t.id));
  r.publicPlayed.push(...cards);r.trick={owner:id,...e};r.passed.clear();
  io.to(r.code).emit("game:played",{owner:id,player:p.name,handName:e.name,count:cards.length,tiles:e.combo});
  if(!p.hand.length){p.finished=true;p.finishOrder=r.finishOrder++;endRound(r,id);return {ok:true};}
  startTrickTurn(r,nextActive(r,id));
  return {ok:true};
}
function possibleMoves(p,trick){
  const hand=p.hand;
  const out=[];
  // Single and pairs/triples.
  for(let i=0;i<hand.length;i++)out.push([hand[i]]);
  for(let i=0;i<hand.length;i++)for(let j=i+1;j<hand.length;j++){
    const a=[hand[i],hand[j]];if(evaluate(a))out.push(a);
  }
  for(let i=0;i<hand.length;i++)for(let j=i+1;j<hand.length;j++)for(let k=j+1;k<hand.length;k++){
    const a=[hand[i],hand[j],hand[k]];if(evaluate(a))out.push(a);
  }
  // 5-card combinations, bounded for predictable server work.
  const h=hand.slice(0,30);
  for(let a=0;a<h.length&&out.length<3500;a++)for(let b=a+1;b<h.length&&out.length<3500;b++)for(let c=b+1;c<h.length&&out.length<3500;c++)for(let d=c+1;d<h.length&&out.length<3500;d++)for(let e=d+1;e<h.length&&out.length<3500;e++){
    const combo=[h[a],h[b],h[c],h[d],h[e]];if(evaluate(combo))out.push(combo);
  }
  return out.filter(c=>!trick||sameLengthBeats(c,trick));
}
function botMove(r,p){
  if(!r.started||r.roundOver||r.turnId!==p.id)return;
  const moves=possibleMoves(p,r.trick);
  if(!moves.length){doPass(r,p.id);return;}
  const diff=r.aiDifficulty;
  let chosen;
  const cmp=(a,b)=>compareEval(evaluate(a),evaluate(b));
  const danger=Math.min(...[...r.players.values()].filter(x=>x.id!==p.id).map(x=>x.hand.length));
  const all=possibleMoves(p,null), index=new Map(p.hand.map((t,i)=>[t.id,i]));
  const mask=m=>m.reduce((v,t)=>v|(1<<index.get(t.id)),0), masks=all.map(mask), memo=new Map([[0,0]]);
  function minimum(m){if(memo.has(m))return memo.get(m);let best=32,bit=m&-m;for(const x of masks)if((x&bit)&&(x&m)===x)best=Math.min(best,1+minimum(m^x));memo.set(m,best);return best;}
  const full=(1<<p.hand.length)-1;
  const unseenHigh=SUITS.length*2-r.publicPlayed.filter(t=>t.n<=2).length-p.hand.filter(t=>t.n<=2).length;
  if(diff==="easy")chosen=moves.sort((a,b)=>a.length-b.length||cmp(a,b))[0];
  else if(diff==="normal")chosen=moves.sort((a,b)=>b.length-a.length||cmp(a,b))[0];
  else if(diff==="hard")chosen=moves.sort((a,b)=>b.length-a.length|| (danger<=2?-cmp(a,b):cmp(a,b)))[0];
  else {chosen=moves.sort((a,b)=>minimum(full^mask(a))-minimum(full^mask(b))||b.length-a.length||(danger<=2?-cmp(a,b):cmp(a,b)))[0];if(r.trick&&danger>3&&unseenHigh>0&&chosen.length===1&&power(chosen[0].n)>=14&&minimum(full^mask(chosen))>=minimum(full)){doPass(r,p.id);return;}}
  doPlay(r,p.id,chosen.map(t=>t.id));
}
function roomFor(socket){const r=rooms.get(socket.data.roomCode);return r||null;}
function addBot(r){
  if(r.players.size>=4)return false;
  const id="bot-"+randId();
  r.players.set(id,{id,name:`AI ${r.players.size}`,socketId:null,ready:true,host:false,bot:true,coins:64,hand:[],finished:false});
  return true;
}
function nextRound(r){
  if(!r.roundOver||r.gameOver||r.round>=r.rounds)return false;
  r.round++;r.gameOver=false;beginRound(r);return true;
}
io.on("connection",socket=>{
  socket.on("room:create",({name,rounds=3,aiDifficulty="normal"}={},cb=()=>{})=>{
    const code=makeCode();const r={code,players:new Map(),hostId:socket.id,started:false,round:0,rounds:[3,5,7].includes(Number(rounds))?Number(rounds):3,aiDifficulty:["easy","normal","hard","veryhard"].includes(aiDifficulty)?aiDifficulty:"normal",timer:null,turnSeconds:30,trick:null,passed:new Set(),roundOver:false,gameOver:false,roundScores:[],roundResults:[]};
    r.players.set(socket.id,{id:socket.id,socketId:socket.id,name:String(name||"플레이어").slice(0,12),ready:true,host:true,bot:false,coins:64,hand:[],finished:false});
    rooms.set(code,r);socket.join(code);socket.data.roomCode=code;cb({ok:true,room:publicRoom(r)});broadcastRoom(r);
  });
  socket.on("room:join",({code,name}={},cb=()=>{})=>{
    const r=rooms.get(String(code||"").trim().toUpperCase());
    if(!r)return cb({ok:false,error:"초대 코드를 찾을 수 없습니다."});
    if(r.started||r.players.size>=4)return cb({ok:false,error:"참가할 수 없는 방입니다."});
    r.players.set(socket.id,{id:socket.id,socketId:socket.id,name:String(name||"플레이어").slice(0,12),ready:false,host:false,bot:false,coins:64,hand:[],finished:false});
    socket.join(r.code);socket.data.roomCode=r.code;cb({ok:true,room:publicRoom(r)});broadcastRoom(r);
  });
  socket.on("player:ready",(ready,cb=()=>{})=>{const r=roomFor(socket),p=r?.players.get(socket.id);if(!p||r.started)return cb({ok:false});p.ready=!!ready;broadcastRoom(r);cb({ok:true});});
  socket.on("room:settings",({rounds,aiDifficulty}={},cb=()=>{})=>{
    const r=roomFor(socket);if(!r||r.hostId!==socket.id||r.started)return cb({ok:false,error:"방장만 설정할 수 있습니다."});
    if([3,5,7].includes(Number(rounds)))r.rounds=Number(rounds);
    if(["easy","normal","hard","veryhard"].includes(aiDifficulty))r.aiDifficulty=aiDifficulty;
    broadcastRoom(r);cb({ok:true});
  });
  socket.on("room:add-ai",(_,cb=()=>{})=>{const r=roomFor(socket);if(!r||r.hostId!==socket.id||r.started)return cb({ok:false,error:"방장만 AI를 추가할 수 있습니다."});if(!addBot(r))return cb({ok:false,error:"방이 가득 찼습니다."});broadcastRoom(r);cb({ok:true});});
  socket.on("room:start",(cb=()=>{})=>{
    const r=roomFor(socket);if(!r||r.hostId!==socket.id)return cb({ok:false,error:"방장만 시작할 수 있습니다."});
    if(r.started)return cb({ok:false,error:"이미 게임이 시작되었습니다."});
    if([...r.players.values()].some(p=>!p.ready))return cb({ok:false,error:"모든 플레이어가 준비를 완료해야 합니다."});
    while(r.players.size<4)addBot(r);r.round=1;r.roundScores=[];r.players.forEach(p=>{p.coins=64;});beginRound(r);broadcastRoom(r);cb({ok:true});
  });
  socket.on("game:play",(ids,cb=()=>{})=>{const r=roomFor(socket);if(!r)return cb({ok:false});const res=doPlay(r,socket.id,ids);cb(res);});
  socket.on("game:pass",(_,cb=()=>{})=>{const r=roomFor(socket);if(!r||r.roundOver||r.turnId!==socket.id)return cb({ok:false,error:"현재 본인의 차례가 아닙니다."});if(!r.trick)return cb({ok:false,error:"새로운 제출 차례에는 패스할 수 없습니다."});doPass(r,socket.id);cb({ok:true});});
  socket.on("game:next-round",({round,ready}={},cb=()=>{})=>{const r=roomFor(socket);if(!r||!r.players.has(socket.id)||!r.roundOver||r.gameOver||r.round!==round||typeof ready!=="boolean")return cb({ok:false,error:"현재 다음 라운드를 준비할 수 없습니다."});if(ready)r.nextReady.add(socket.id);else r.nextReady.delete(socket.id);io.to(r.code).emit("game:round-ready",{round,ready:[...r.nextReady]});cb({ok:true});if(r.players.size===4&&[...r.players.keys()].every(id=>r.nextReady.has(id)))nextRound(r);});
  socket.on("game:remaining-hand",({round,id}={},cb=()=>{})=>{const r=roomFor(socket);if(!r||!r.players.has(socket.id)||!r.roundOver||r.round!==round||!r.players.has(id))return cb({ok:false});cb({ok:true,hand:r.players.get(id).hand});});
  socket.on("game:again",(_,cb=()=>{})=>{const r=roomFor(socket);if(!r||r.hostId!==socket.id||!r.gameOver)return cb({ok:false});r.gameOver=false;r.round=1;r.roundScores=[];r.players.forEach(p=>p.coins=64);beginRound(r);cb({ok:true});});
  socket.on("game:lobby",(_,cb=()=>{})=>{const r=roomFor(socket);if(!r||r.hostId!==socket.id||!r.gameOver)return cb({ok:false,error:"방장만 대기실로 돌아갈 수 있습니다."});stopTimer(r);r.started=false;r.gameOver=false;r.roundOver=false;r.round=0;r.trick=null;r.turnId=null;r.passed.clear();r.roundResults=[];r.roundScores=[];r.players.forEach(p=>{p.hand=[];p.coins=64;p.finished=false;p.ready=p.host||p.bot;});broadcastRoom(r);cb({ok:true});});
  socket.on("disconnect",()=>{const r=roomFor(socket);if(!r)return;stopTimer(r);r.players.delete(socket.id);if(!r.players.size){rooms.delete(r.code);return;}if(r.hostId===socket.id){const next=[...r.players.values()].find(p=>!p.bot);if(next){r.hostId=next.id;next.host=true;}}broadcastRoom(r);});
});
server.listen(PORT,"0.0.0.0",()=>console.log(`Lexio server listening on ${PORT}`));
