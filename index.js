const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const { Telegraf, Markup } = require("telegraf");

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN;
const APP_URL = (process.env.APP_URL || "").replace(/\/$/, "");
const PORT = process.env.PORT || 8080;

if (!TOKEN) throw new Error("توکن ربات پیدا نشد (TELEGRAM_BOT_TOKEN)");

// ---------- وضعیت اتاق‌ها ----------
// rooms: roomId -> { playing, position, updatedAt(sec), video, clients:Set }
const rooms = new Map();

function currentPos(room) {
  let pos = room.position;
  if (room.playing) pos += Date.now() / 1000 - room.updatedAt;
  return pos;
}

function setPos(room, pos, playing) {
  room.position = Math.max(0, pos);
  room.updatedAt = Date.now() / 1000;
  room.playing = playing;
}

function stateMsg(room) {
  return JSON.stringify({
    type: "state",
    playing: room.playing,
    position: currentPos(room),
    server_time: Date.now() / 1000,
    video: room.video,
    members: room.clients.size,
  });
}

function broadcast(room) {
  const msg = stateMsg(room);
  for (const ws of room.clients) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

// ---------- سرور HTTP + WebSocket ----------
const server = http.createServer((req, res) => {
  const file = path.join(__dirname, "web", "index.html");
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(500);
      return res.end("index.html پیدا نشد");
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const roomId = url.searchParams.get("room") || "";
  const video = url.searchParams.get("video") || "";
  if (!roomId) return ws.close();

  let room = rooms.get(roomId);
  if (!room) {
    room = { playing: false, position: 0, updatedAt: Date.now() / 1000, video, clients: new Set() };
    rooms.set(roomId, room);
  }
  room.clients.add(ws);
  ws.send(JSON.stringify({ type: "hello" }));
  broadcast(room);

  ws.on("message", (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch { return; }

    switch (data.type) {
      case "ping":
        ws.send(JSON.stringify({ type: "pong", t: data.t }));
        break;
      case "play":
        if (!room.playing) setPos(room, Number(data.position ?? room.position), true);
        broadcast(room);
        break;
      case "pause":
        if (room.playing) setPos(room, Number(data.position ?? room.position), false);
        broadcast(room);
        break;
      case "seek":
        setPos(room, Number(data.position || 0), room.playing);
        broadcast(room);
        break;
      case "chat": {
        const payload = JSON.stringify({
          type: "chat",
          name: String(data.name || "ناشناس").slice(0, 50),
          text: String(data.text || "").slice(0, 500),
        });
        for (const c of room.clients) if (c.readyState === 1) c.send(payload);
        break;
      }
    }
  });

  ws.on("close", () => {
    room.clients.delete(ws);
    if (room.clients.size === 0) rooms.delete(roomId);
    else broadcast(room);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[web] listening on port ${PORT}`);
});

// ---------- ربات تلگرام ----------
const bot = new Telegraf(TOKEN);

bot.start((ctx) =>
  ctx.reply(
    "سلام! برای تماشای همزمان بنویسید:\n" +
    "/watch لینک-مستقیم-ویدیو\n" +
    "(لینک باید با https:// شروع شود و mp4 یا m3u8 باشد)"
  )
);

bot.command("watch", (ctx) => {
  const parts = ctx.message.text.trim().split(/\s+/);
  const video = parts[1];

  if (!video) {
    return ctx.reply("لطفاً لینک مستقیم ویدیو را هم بدهید:\n/watch https://example.com/video.mp4");
  }
  if (!video.startsWith("https://")) {
    return ctx.reply("لینک باید با https:// شروع شود.");
  }
  if (!APP_URL.startsWith("https://")) {
    return ctx.reply("آدرس سرور (APP_URL) هنوز در تنظیمات هاست وارد نشده است.");
  }

  const roomId = `${ctx.chat.id}-${ctx.message.message_id}`;
  const url = `${APP_URL}/?room=${encodeURIComponent(roomId)}&video=${encodeURIComponent(video)}`;

  return ctx.reply(
    "اتاق تماشا ساخته شد. روی دکمه بزنید و همه همین‌جا وارد شوند.",
    Markup.inlineKeyboard([Markup.button.webApp("🎬 ورود به اتاق تماشا", url)])
  );
});

bot.launch().then(() => console.log("[bot] running (polling)"));

process.once("SIGINT", () => { bot.stop("SIGINT"); server.close(); });
process.once("SIGTERM", () => { bot.stop("SIGTERM"); server.close(); });
