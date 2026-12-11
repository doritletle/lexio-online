const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 3000;

app.get("/health", (_req, res) => res.status(200).json({ ok: true }));
app.use(express.static("public"));

const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TURN_SECONDS = 30;
const SUITS = ["cloud", "star", "moon", "sun"]; // weak -> strong

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}
function publicRoom(room) {
  return {
    code: room.code,
    started: room.started,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, ready: p.ready, host: p.host
    }))
  };
}
function broadcastRoom(room) { io.to(room.code).emit("room:update", publicRoom(room)); }
function stopTurnClock(room) {
  if (room.tickInterval) clearInterval(room.tickInterval);
  room.tickInterval = null;
}
function startTurnClock(room) {
  stopTurnClock(room);
  room.turnDeadline = Date.now() + TURN_SECONDS * 1000;
  room.tickInterval = setInterval(() => {
    if (!room.game || room.game.over) return stopTurnClock(room);
    io.to(room.code).emit("game:tick", { deadline: room.turnDeadline });
    if (Date.now() >= room.turnDeadline) {
      const currentId = room.game.order[room.game.turnIndex];
      if (room.game.lastPlay && currentId !== room.game.lastPlay.playerId) {
        passTurn(room, currentId, true);
      } else {
        const hand = room.game.hands.get(currentId) || [];
        const weakest = [...hand].sort(compareTiles)[0];
        if (weakest) playTiles(room, currentId, [weakest.id], true);
      }
    }
  }, 500);
}
function stopRoom(room) {
  stopTurnClock(room);
  if (room.roomExpiry) clearTimeout(room.roomExpiry);
}
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;
  if (!room) return;
  room.players.delete(socket.id);
  if (!room.players.size) {
    stopRoom(room);
    rooms.delete(code);
    return;
  }
  if (![...room.players.values()].some(p => p.host)) room.players.values().next().value.host = true;
  if (room.started && room.game && !room.game.over) {
    // A disconnected player is removed from the active round; remaining players continue.
    room.game.hands.delete(socket.id);
    room.game.order = room.game.order.filter(id => id !== socket.id);
    if (room.game.order.length < 2) {
      room.game.over = true;
      stopTurnClock(room);
    } else {
      if (room.game.turnIndex >= room.game.order.length) room.game.turnIndex = 0;
      if (room.game.lastPlay && room.game.lastPlay.playerId === socket.id) {
        room.game.lastPlay = null;
        room.game.passes.clear();
      }
      startTurnClock(room);
    }
    sendGameStates(room);
  }
  broadcastRoom(room);
}
function tileRank(tile) {
  if (tile.num === 1) return 14;
  if (tile.num === 2) return 15;
  return tile.num;
}
function compareTiles(a, b) {
  return tileRank(a) - tileRank(b) || a.suit - b.suit;
}
function comboFor(cards, maxNumber) {
  if (![1, 2, 3, 5].includes(cards.length)) return null;
  const sorted = [...cards].sort(compareTiles);
  const nums = sorted.map(c => c.num);
  const counts = new Map();
  for (const n of nums) counts.set(n, (counts.get(n) || 0) + 1);
  if (cards.length === 1) {
    const c = sorted[0];
    return { size: 1, type: "single", label: "싱글", key: [tileRank(c), c.suit] };
  }
  if (cards.length === 2) {
    if (counts.size !== 1) return null;
    const c = sorted[1];
    return { size: 2, type: "pair", label: "페어", key: [tileRank(c), c.suit] };
  }
  if (cards.length === 3) {
    if (counts.size !== 1) return null;
    return { size: 3, type: "triple", label: "트리플", key: [tileRank(sorted[0])] };
  }

  const groups = [...counts.entries()].sort((a,b) => b[1]-a[1]);
  const isFlush = cards.every(c => c.suit === cards[0].suit);
  const straightRanks = nums.map(n => n === 1 ? maxNumber + 1 : n).sort((a,b)=>a-b);
  const isStraight = new Set(nums).size === 5 &&
    straightRanks.every((v,i)=> i === 0 || v === straightRanks[i-1] + 1) &&
    !(nums.includes(2) && nums.includes(1));
  const maxCard = [...cards].sort((a,b) => {
    const ar = a.num === 1 ? maxNumber + 1 : a.num;
    const br = b.num === 1 ? maxNumber + 1 : b.num;
    return ar - br || a.suit - b.suit;
  }).at(-1);

  let type, category, key;
  if (isStraight && isFlush) {
    type="straightFlush"; category=5; key=[maxCard.num === 1 ? maxNumber+1 : maxCard.num, maxCard.suit];
  } else if (groups[0][1] === 4) {
    type="fourKind"; category=4; key=[tileRank({num:groups[0][0]})];
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    type="fullHouse"; category=3; key=[tileRank({num:groups[0][0]})];
  } else if (isFlush) {
    type="flush"; category=2;
    key=cards.map(c=>[tileRank(c),c.suit]).sort((a,b)=>b[0]-a[0]||b[1]-a[1]).flat();
  } else if (isStraight) {
    type="straight"; category=1; key=[maxCard.num === 1 ? maxNumber+1 : maxCard.num, maxCard.suit];
  } else return null;
  const labels = { straight:"스트레이트", flush:"플러시", fullHouse:"풀하우스", fourKind:"포카드", straightFlush:"스트레이트 플러시" };
  return { size:5, type, label:labels[type], category, key };
}
function compareKeys(a,b) {
  const len=Math.max(a.length,b.length);
  for(let i=0;i<len;i++){const d=(a[i]||0)-(b[i]||0);if(d) return d;}
  return 0;
}
function beats(next, previous) {
  if (!previous) return true;
  if (next.size !== previous.size) return false;
  if (next.size === 5 && next.category !== previous.category) return next.category > previous.category;
  return compareKeys(next.key, previous.key) > 0;
}
function makeDeck(maxNumber) {
  const deck=[];
  for(let suit=0;suit<4;suit++) for(let num=1;num<=maxNumber;num++)
    deck.push({id:`${suit}-${num}`,suit,num});
  for(let i=deck.length-1;i>0;i--){const j=crypto.randomInt(i+1);[deck[i],deck[j]]=[deck[j],deck[i]];}
  return deck;
}
function startGame(room) {
  const count=room.players.size;
  if(count<3 || count>4) return {ok:false,error:"렉시오 기본 규칙은 현재 3~4명 플레이를 지원해. AI 좌석은 다음 단계에서 추가할게."};
  const maxNumber=count===3?9:13;
  const handSize=count===3?12:13;
  const deck=makeDeck(maxNumber);
  const order=[...room.players.keys()];
  const hands=new Map();
  for(let i=0;i<count;i++) hands.set(order[i],deck.slice(i*handSize,(i+1)*handSize).sort(compareTiles));
  let leader=order.find(id=>(hands.get(id)||[]).some(t=>t.num===3&&t.suit===0));
  if(!leader) leader=order[0];
  const game={
    order, hands, turnIndex:order.indexOf(leader), lastPlay:null, passes:new Set(),
    over:false, ranking:[], maxNumber, handSize, startedAt:Date.now()
  };
  room.game=game; room.started=true;
  sendGameStates(room); startTurnClock(room);
  return {ok:true};
}
function stateFor(room, playerId) {
  const g=room.game;
  const players=g.order.map(id=>{
    const p=room.players.get(id);
    return {id,name:p?.name||"나간 플레이어",tiles:(g.hands.get(id)||[]).length,host:!!p?.host,
      rank:g.ranking.findIndex(x=>x.id===id)+1 || null};
  });
  return {
    code:room.code, players, hand:g.hands.get(playerId)||[],
    currentPlayerId:g.order[g.turnIndex], lastPlay:g.lastPlay?{
      playerId:g.lastPlay.playerId, playerName:room.players.get(g.lastPlay.playerId)?.name||"플레이어",
      cards:g.lastPlay.cards, combo:g.lastPlay.combo
    }:null,
    passed:[...g.passes], deadline:room.turnDeadline, over:g.over,
    ranking:g.ranking.map((r,i)=>({id:r.id,name:room.players.get(r.id)?.name||"플레이어",place:i+1,remaining:r.remaining}))
  };
}
function sendGameStates(room) {
  if(!room.game) return;
  for(const id of room.game.order) io.to(id).emit("game:state",stateFor(room,id));
}
function finishRound(room, winnerId) {
  const g=room.game;
  g.over=true; stopTurnClock(room);
  g.ranking=[{id:winnerId,remaining:0}];
  const rest=g.order.filter(id=>id!==winnerId).map(id=>({id,remaining:(g.hands.get(id)||[]).length}))
    .sort((a,b)=>a.remaining-b.remaining);
  g.ranking.push(...rest);
  io.to(room.code).emit("game:round-over",{ranking:g.ranking.map((r,i)=>({
    id:r.id,name:room.players.get(r.id)?.name||"플레이어",place:i+1,remaining:r.remaining
  }))});
  sendGameStates(room);
}
function advance(room) {
  const g=room.game;
  if(g.over) return;
  g.turnIndex=(g.turnIndex+1)%g.order.length;
  startTurnClock(room);
  sendGameStates(room);
}
function playTiles(room, playerId, ids, timed=false) {
  const g=room.game;
  if(!g || g.over || g.order[g.turnIndex]!==playerId) return {ok:false,error:"지금은 네 차례가 아니야."};
  const hand=g.hands.get(playerId)||[];
  if(!Array.isArray(ids) || ![1,2,3,5].includes(ids.length) || new Set(ids).size!==ids.length)
    return {ok:false,error:"타일은 1개, 2개, 3개 또는 5개 조합으로 선택해야 해."};
  const cards=ids.map(id=>hand.find(t=>t.id===id));
  if(cards.some(c=>!c)) return {ok:false,error:"선택한 타일을 찾을 수 없어."};
  const combo=comboFor(cards,g.maxNumber);
  if(!combo) return {ok:false,error:"유효한 족보가 아니야."};
  if(g.lastPlay && !beats(combo,g.lastPlay.combo)) return {ok:false,error:"이전 조합보다 높은 족보를 내야 해."};
  const remaining=hand.filter(t=>!ids.includes(t.id));
  g.hands.set(playerId,remaining);
  g.lastPlay={playerId,cards,combo};
  g.passes.clear();
  io.to(room.code).emit("game:played",{
    playerName:room.players.get(playerId)?.name||"플레이어",
    cards,combo,timed
  });
  if(remaining.length===0){finishRound(room,playerId);return {ok:true};}
  advance(room);
  return {ok:true};
}
function passTurn(room, playerId, timed=false) {
  const g=room.game;
  if(!g || g.over || g.order[g.turnIndex]!==playerId) return {ok:false,error:"지금은 네 차례가 아니야."};
  if(!g.lastPlay || g.lastPlay.playerId===playerId) return {ok:false,error:"선 상태에서는 패스할 수 없어."};
  g.passes.add(playerId);
  io.to(room.code).emit("game:passed",{playerName:room.players.get(playerId)?.name||"플레이어",timed});
  const otherPlayers=g.order.filter(id=>id!==g.lastPlay.playerId);
  if(otherPlayers.every(id=>g.passes.has(id))){
    g.turnIndex=g.order.indexOf(g.lastPlay.playerId);
    g.lastPlay=null; g.passes.clear();
    startTurnClock(room); sendGameStates(room);
  } else advance(room);
  return {ok:true};
}

io.on("connection", socket => {
  socket.on("room:create", ({name} = {}, cb = () => {}) => {
    leaveRoom(socket);
    const code=makeCode();
    const room={code,players:new Map(),started:false,game:null,tickInterval:null,turnDeadline:null};
    room.players.set(socket.id,{id:socket.id,name:String(name||"플레이어").slice(0,12),ready:true,host:true});
    rooms.set(code,room); socket.join(code); socket.data.roomCode=code;
    cb({ok:true,room:publicRoom(room)}); broadcastRoom(room);
  });
  socket.on("room:join", ({code,name} = {}, cb = () => {}) => {
    const normalized=String(code||"").trim().toUpperCase();
    const room=rooms.get(normalized);
    if(!room) return cb({ok:false,error:"초대 코드를 찾을 수 없어."});
    if(room.started) return cb({ok:false,error:"이미 게임이 시작된 방이야."});
    if(room.players.size>=4) return cb({ok:false,error:"방이 가득 찼어."});
    leaveRoom(socket);
    room.players.set(socket.id,{id:socket.id,name:String(name||"플레이어").slice(0,12),ready:false,host:false});
    socket.join(normalized); socket.data.roomCode=normalized;
    cb({ok:true,room:publicRoom(room)}); broadcastRoom(room);
  });
  socket.on("player:ready",(ready,cb=()=>{})=>{
    const room=rooms.get(socket.data.roomCode);
    if(!room||room.started) return cb({ok:false});
    const p=room.players.get(socket.id);if(!p)return cb({ok:false});
    p.ready=!!ready;broadcastRoom(room);cb({ok:true});
  });
  socket.on("room:start",cb=()=>{
    const room=rooms.get(socket.data.roomCode);
    if(!room)return cb({ok:false,error:"방을 찾을 수 없어."});
    const host=room.players.get(socket.id);
    if(!host?.host)return cb({ok:false,error:"방장만 시작할 수 있어."});
    if(room.players.size<3)return cb({ok:false,error:"현재 기본 규칙은 최소 3명이 필요해. AI 플레이어는 다음 단계에서 추가할게."});
    if(![...room.players.values()].every(p=>p.ready))return cb({ok:false,error:"모든 플레이어가 준비해야 해."});
    const result=startGame(room);if(result.ok)broadcastRoom(room);cb(result);
  });
  socket.on("game:play",(ids,cb=()=>{})=>{
    const room=rooms.get(socket.data.roomCode);if(!room)return cb({ok:false,error:"방을 찾을 수 없어."});
    const result=playTiles(room,socket.id,ids);cb(result);
  });
  socket.on("game:pass",cb=()=>{
    const room=rooms.get(socket.data.roomCode);if(!room)return cb({ok:false,error:"방을 찾을 수 없어."});
    const result=passTurn(room,socket.id);cb(result);
  });
  socket.on("disconnect",()=>leaveRoom(socket));
});
server.listen(PORT,"0.0.0.0",()=>console.log(`Lexio server listening on 0.0.0.0:${PORT}`));
