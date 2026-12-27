import express from "express";
import cors from "cors";
import { createServer } from "http";
import dotenv from "dotenv";
import { setupWebSocket } from "./websocket/socketServer.js";
import authRoutes from "./routes/authRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import friendRoutes from "./routes/friendRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import { initializeDatabase } from "./models/initDB.js";

dotenv.config();

if (!process.env.JWT_SECRET) {
  console.error("❌ Missing JWT_SECRET environment variable");
  process.exit(1);
}

const app = express();

app.use(express.json());

const allowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(",").map((origin) => origin.trim())
  : null;

app.use(
  cors({
    origin: allowedOrigins || true,
    credentials: true,
  })
);

app.get("/", (req, res) => {
  res.send("✅ Let's Connect server is running successfully!");
});

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", uptime: Math.round(process.uptime()) });
});

app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/friends", friendRoutes);
app.use("/api/users", userRoutes);

const server = createServer(app);
setupWebSocket(server);

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    await initializeDatabase();
    server.listen(PORT, () =>
      console.log(`🚀 Server running on port ${PORT}`)
    );
  } catch (err) {
    console.error("❌ Server startup failed:", err);
    process.exit(1);
  }
}

startServer();
