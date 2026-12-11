const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () =>
      CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]
    ).join("");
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
function broadcast(room) {
  io.to(room.code).emit("room:update", publicRoom(room));
}
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;
  if (!room) return;
  room.players.delete(socket.id);
  if (room.players.size === 0) {
    clearInterval(room.timer);
    rooms.delete(code);
    return;
  }
  if (![...room.players.values()].some(p => p.host)) {
    const next = room.players.values().next().value;
    next.host = true;
  }
  broadcast(room);
}

io.on("connection", socket => {
  socket.on("room:create", ({ name } = {}, cb = () => {}) => {
    leaveRoom(socket);
    const code = makeCode();
    const room = { code, players: new Map(), started: false, timer: null, seconds: 30 };
    room.players.set(socket.id, {
      id: socket.id, name: String(name || "플레이어").slice(0, 12), ready: true, host: true
    });
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    cb({ ok: true, room: publicRoom(room) });
    broadcast(room);
  });

  socket.on("room:join", ({ code, name } = {}, cb = () => {}) => {
    const normalized = String(code || "").trim().toUpperCase();
    const room = rooms.get(normalized);
    if (!room) return cb({ ok: false, error: "초대 코드를 찾을 수 없어." });
    if (room.started) return cb({ ok: false, error: "이미 게임이 시작된 방이야." });
    if (room.players.size >= 4) return cb({ ok: false, error: "방이 가득 찼어." });
    leaveRoom(socket);
    room.players.set(socket.id, {
      id: socket.id, name: String(name || "플레이어").slice(0, 12), ready: false, host: false
    });
    socket.join(normalized);
    socket.data.roomCode = normalized;
    cb({ ok: true, room: publicRoom(room) });
    broadcast(room);
  });

  socket.on("player:ready", (ready, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.started) return cb({ ok: false });
    const player = room.players.get(socket.id);
    if (!player) return cb({ ok: false });
    player.ready = !!ready;
    broadcast(room);
    cb({ ok: true });
  });

  socket.on("room:start", (cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb({ ok: false, error: "방을 찾을 수 없어." });
    const host = room.players.get(socket.id);
    if (!host?.host) return cb({ ok: false, error: "방장만 시작할 수 있어." });
    if (room.players.size < 2) return cb({ ok: false, error: "최소 2명이 필요해." });
    if (![...room.players.values()].every(p => p.ready))
      return cb({ ok: false, error: "모든 플레이어가 준비해야 해." });
    room.started = true;
    room.seconds = 30;
    io.to(room.code).emit("game:started", { message: "게임 시작 준비 완료", seconds: 30 });
    broadcast(room);
    cb({ ok: true });
  });

  // 연결 확인용 임시 이벤트. 실제 타일 규칙/제출 판정은 아직 연결되지 않았습니다.
  socket.on("turn:test-action", (action, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started) return cb({ ok: false });
    io.to(room.code).emit("game:test-action", {
      player: room.players.get(socket.id)?.name || "플레이어",
      action: action === "pass" ? "패스" : "제출(연결 테스트)"
    });
    cb({ ok: true });
  });

  socket.on("disconnect", () => leaveRoom(socket));
});

server.listen(PORT, () => console.log(`Lexio server listening on ${PORT}`));
