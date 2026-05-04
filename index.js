import express from "express";
import cors from "cors";
import session from "express-session";
import fetch from "node-fetch";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../");

const app = express();
const PORT = process.env.PORT || 5000;

// ====== MIDDLEWARE ======
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

app.use((req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  next();
});

// ⚠️ STATIC REMOVE (conflict avoid)
// app.use(express.static(rootDir));

// ====== SESSION ======
app.use(session({
  secret: process.env.SESSION_SECRET || "zerostar_secret_2026",
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: false,
    maxAge: 5 * 24 * 60 * 60 * 1000
  }
}));

// ====== TEST ROUTES (VERY IMPORTANT) ======
app.get("/", (req, res) => {
  res.send("Backend working ✅");
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok" });
});

// ====== DISCORD API ======
const BOT_HEADERS = {
  Authorization: `Bot ${process.env.BOT_TOKEN}`
};

const discordApi = (path) =>
  fetch(`https://discord.com/api/v10${path}`, { headers: BOT_HEADERS }).then(r => r.json());

const getBaseUrl = (req) => {
  const protocol = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["host"];
  return `${protocol}://${host}`;
};

const OWNER_ID = "1241898650058100838";
const DEV_ID   = "1362901984373510244";

// ====== CACHE ======
let _guildCache = null;
let _guildCacheTime = 0;
const GUILD_CACHE_TTL = 5 * 60 * 1000;

async function getGuildStats() {
  const now = Date.now();
  if (_guildCache && now - _guildCacheTime < GUILD_CACHE_TTL) return _guildCache;

  const guilds = await discordApi("/users/@me/guilds?limit=200");
  if (!Array.isArray(guilds)) return { totalServers: 0, totalUsers: 0 };

  const totalServers = guilds.length;

  const results = await Promise.allSettled(
    guilds.map(g => discordApi(`/guilds/${g.id}?with_counts=true`))
  );

  let totalUsers = 0;
  for (const r of results) {
    if (r.status === "fulfilled" && r.value?.approximate_member_count) {
      totalUsers += r.value.approximate_member_count;
    }
  }

  _guildCache = { totalServers, totalUsers };
  _guildCacheTime = now;
  return _guildCache;
}

const avatarUrl = (user) => {
  if (!user || !user.avatar) return `https://cdn.discordapp.com/embed/avatars/0.png`;
  const ext = user.avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
};

const cleanName = (n) =>
  (n || "").replace(/[^\x20-\x7E\u00C0-\uFFFF]/g, "").replace(/\s+/g, " ").trim();

// ====== STATS API ======
app.get("/api/stats", async (req, res) => {
  try {
    const guildId = process.env.SUPPORT_SERVER_ID;

    const [[guild, botUser, owner, dev], guildStats] = await Promise.all([
      Promise.all([
        discordApi(`/guilds/${guildId}?with_counts=true`),
        discordApi("/users/@me"),
        discordApi(`/users/${OWNER_ID}`),
        discordApi(`/users/${DEV_ID}`)
      ]),
      getGuildStats()
    ]);

    const serverIcon = guild.icon
      ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${guild.icon.startsWith("a_") ? "gif" : "png"}?size=128`
      : null;

    res.json({
      totalServers: guildStats.totalServers,
      totalUsers: guildStats.totalUsers,
      server: {
        name: guild.name || "Support Server",
        icon: serverIcon,
        members: guild.approximate_member_count || 0,
        online: guild.approximate_presence_count || 0
      },
      owner: {
        name: cleanName(owner.global_name || owner.username),
        avatar: avatarUrl(owner)
      },
      dev: {
        name: cleanName(dev.global_name || dev.username),
        avatar: avatarUrl(dev)
      },
      bot: {
        name: cleanName(botUser.global_name || botUser.username),
        avatar: avatarUrl(botUser)
      }
    });
  } catch (err) {
    console.error("Stats error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ====== /api/me ======
app.get("/api/me", (req, res) => {
  if (!req.session.user) return res.status(401).json({ loggedIn: false });

  const u = req.session.user;

  res.json({
    loggedIn: true,
    id: u.id,
    username: u.username,
    globalName: u.global_name || u.username,
    email: u.email || "Not provided",
    avatar: avatarUrl(u)
  });
});

// ====== DISCORD OAUTH ======
app.get("/auth/discord", (req, res) => {
  const redirectUri = `${getBaseUrl(req)}/auth/discord/callback`;
  const url = `https://discord.com/oauth2/authorize?client_id=${process.env.DISCORD_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=identify%20email`;
  res.redirect(url);
});

app.get("/auth/discord/callback", async (req, res) => {
  try {
    const code = req.query.code;
    const redirectUri = `${getBaseUrl(req)}/auth/discord/callback`;

    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri
      })
    });

    const tokenData = await tokenRes.json();

    const userRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });

    req.session.user = await userRes.json();
    res.redirect("/staff-form.html");
  } catch (error) {
    console.error("Auth error:", error);
    res.redirect("/staff.html");
  }
});

// ====== STAFF APPLY ======
app.post("/api/staff/apply", async (req, res) => {
  if (!req.session.user)
    return res.status(401).json({ success: false, error: "Login required" });

  const u = req.session.user;

  const embed = {
    title: "New Staff Application",
    color: 0x8a6cff,
    fields: [
      { name: "User", value: u.username },
      { name: "ID", value: u.id }
    ],
    timestamp: new Date().toISOString()
  };

  try {
    await fetch(process.env.DISCORD_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embeds: [embed] })
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ====== FINAL FALLBACK (LAST) ======
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`✅ ZeroStar server is live on port ${PORT}`);
});
