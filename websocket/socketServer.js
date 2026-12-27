import { WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import {
  saveMessage,
  getRecentMessages,
  markAsDelivered,
  markAsSeen,
  updateLastSeen,
} from "../models/messageModel.js";
import { areFriends } from "../models/friendModel.js";
import { pool } from "../db.js";

dotenv.config();

// Map of userId -> Set<WebSocket> for multi-tab / multi-device support
export const clients = new Map();

export function isUserOnline(userId) {
  const sockets = clients.get(Number(userId));
  if (!sockets) return false;
  for (const ws of sockets) {
    if (ws.readyState === 1) return true;
  }
  return false;
}

export function sendToUser(userId, payload) {
  const sockets = clients.get(Number(userId));
  if (!sockets) return 0;

  const serialized =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  let sentCount = 0;

  for (const ws of sockets) {
    if (ws.readyState === 1) {
      ws.send(serialized);
      sentCount += 1;
    }
  }
  return sentCount;
}

export function getOnlineUsernames() {
  const usernames = [];
  for (const sockets of clients.values()) {
    for (const ws of sockets) {
      if (ws.readyState === 1 && ws.user?.username) {
        usernames.push(ws.user.username);
        break;
      }
    }
  }
  return usernames;
}

async function resolveUser(identifier) {
  if (identifier === null || identifier === undefined) return null;

  const numericId = Number(identifier);
  if (Number.isInteger(numericId) && numericId > 0 && String(identifier).trim() !== "") {
    const res = await pool.query(
      "SELECT id, username FROM users WHERE id = $1 AND is_verified = TRUE",
      [numericId]
    );
    return res.rows[0] || null;
  }

  if (typeof identifier === "string" && identifier.trim()) {
    const res = await pool.query(
      "SELECT id, username FROM users WHERE username = $1 AND is_verified = TRUE",
      [identifier.trim()]
    );
    return res.rows[0] || null;
  }

  return null;
}

function broadcast(msg) {
  const serialized = JSON.stringify(msg);
  for (const sockets of clients.values()) {
    for (const client of sockets) {
      if (client.readyState === 1) {
        client.send(serialized);
      }
    }
  }
}

export function setupWebSocket(server) {
  const wss = new WebSocketServer({ server });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);

  wss.on("close", () => {
    clearInterval(heartbeatInterval);
  });

  wss.on("connection", async (ws, req) => {
    try {
      if (!process.env.JWT_SECRET) {
        return ws.close(1011, "Server misconfigured");
      }

      const url = new URL(req.url || "/", "http://localhost");
      const token = url.searchParams.get("token");
      if (!token) {
        return ws.close(1008, "Authentication required");
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const userRes = await pool.query(
        "SELECT id, username, email, is_verified FROM users WHERE id = $1",
        [decoded.id]
      );
      const dbUser = userRes.rows[0];
      if (!dbUser || !dbUser.is_verified) {
        return ws.close(1008, "Unauthorized");
      }

      ws.user = {
        id: dbUser.id,
        username: dbUser.username,
        email: dbUser.email,
      };
      ws.isAlive = true;

      ws.on("pong", () => {
        ws.isAlive = true;
      });

      const wasOnline = isUserOnline(dbUser.id);
      if (!clients.has(dbUser.id)) {
        clients.set(dbUser.id, new Set());
      }
      clients.get(dbUser.id).add(ws);

      console.log(`✅ ${ws.user.username} connected (ID: ${ws.user.id})`);

      // 1. Send recent global messages if any exist
      const history = await getRecentMessages();
      if (history.length > 0) {
        ws.send(JSON.stringify({ type: "history", messages: history }));
      }

      // 2. Deliver queued offline private messages
      const pending = await pool.query(
        `
        SELECT m.*, u.username AS sender_name
        FROM messages m
        JOIN users u ON m.sender_id = u.id
        WHERE m.receiver_id = $1 AND m.delivered = FALSE
        ORDER BY m.created_at ASC;
        `,
        [dbUser.id]
      );

      for (const msg of pending.rows) {
        ws.send(
          JSON.stringify({
            type: "private",
            id: msg.id,
            from: msg.sender_name,
            fromId: msg.sender_id,
            to: ws.user.username,
            toId: dbUser.id,
            text: msg.content,
            time: new Date(msg.created_at).toISOString(),
            delivered: true,
            seen: msg.seen,
            isHistory: false,
          })
        );
        await markAsDelivered(msg.id, dbUser.id);
        sendToUser(msg.sender_id, {
          type: "delivered",
          messageId: msg.id,
          byId: dbUser.id,
        });
      }

      // 3. Broadcast presence update
      const onlineUsers = getOnlineUsernames();
      if (!wasOnline) {
        broadcast({
          type: "status",
          message: `${ws.user.username} joined the chat`,
          users: onlineUsers,
        });
      } else {
        ws.send(JSON.stringify({ type: "status", users: onlineUsers }));
      }

      // 4. Handle incoming messages
      ws.on("message", async (data) => {
        let msg;
        try {
          msg = JSON.parse(data);
        } catch {
          console.error("❌ Invalid message JSON");
          return;
        }

        if (!msg || typeof msg.type !== "string") return;

        // Global chat
        if (msg.type === "chat") {
          if (typeof msg.text !== "string" || !msg.text.trim()) return;
          const saved = await saveMessage(ws.user.id, null, msg.text, true);
          broadcast({
            type: "chat",
            id: saved.id,
            from: ws.user.username,
            text: msg.text,
            time: new Date(saved.created_at).toISOString(),
            isHistory: false,
          });
          return;
        }

        // Private 1-on-1 message
        if (msg.type === "private") {
          if (typeof msg.text !== "string" || !msg.text.trim()) return;

          const receiver = await resolveUser(msg.to);
          if (!receiver) {
            console.warn(`⚠️ Unknown receiver: ${msg.to}`);
            return;
          }

          if (receiver.id === ws.user.id) return;

          const friends = await areFriends(ws.user.id, receiver.id);
          if (!friends) {
            ws.send(
              JSON.stringify({
                type: "error",
                message: "You can only message accepted friends.",
              })
            );
            return;
          }

          const receiverOnline = isUserOnline(receiver.id);
          const saved = await saveMessage(
            ws.user.id,
            receiver.id,
            msg.text,
            receiverOnline
          );

          const privateMessage = {
            type: "private",
            id: saved.id,
            clientTempId: msg.clientTempId || null,
            from: ws.user.username,
            fromId: ws.user.id,
            to: receiver.username,
            toId: receiver.id,
            text: msg.text,
            time: new Date(saved.created_at).toISOString(),
            delivered: saved.delivered,
            seen: saved.seen,
            isHistory: false,
          };

          if (receiverOnline) {
            sendToUser(receiver.id, privateMessage);
          }

          // Sync across sender's own tabs/devices and confirm message ID/delivery
          sendToUser(ws.user.id, privateMessage);
          return;
        }

        // Typing indicator
        if (msg.type === "typing" && msg.to) {
          const targetUser = await resolveUser(msg.to);
          if (!targetUser || targetUser.id === ws.user.id) return;

          if (!(await areFriends(ws.user.id, targetUser.id))) return;

          sendToUser(targetUser.id, {
            type: "typing",
            user: ws.user.username,
            fromId: ws.user.id,
          });
          return;
        }

        // Delivery acknowledgment from receiver
        if (msg.type === "delivered" && msg.messageId) {
          const senderId = await markAsDelivered(msg.messageId, ws.user.id);
          if (senderId) {
            sendToUser(senderId, {
              type: "delivered",
              messageId: msg.messageId,
              byId: ws.user.id,
            });
          }
          return;
        }

        // Seen receipt from receiver (ws.user.id is always the viewer/receiver)
        if (msg.type === "seen") {
          const peerId = Number(msg.peerId || msg.fromId);
          if (!Number.isInteger(peerId) || peerId <= 0 || peerId === ws.user.id) {
            return;
          }

          const updatedIds = await markAsSeen(peerId, ws.user.id);
          if (updatedIds.length > 0) {
            sendToUser(peerId, {
              type: "seen",
              from: ws.user.username,
              fromId: ws.user.id,
              messageIds: updatedIds,
            });
          }
          return;
        }
      });

      ws.on("close", async () => {
        const userSockets = clients.get(ws.user.id);
        if (userSockets) {
          userSockets.delete(ws);
          if (userSockets.size === 0) {
            clients.delete(ws.user.id);
            await updateLastSeen(ws.user.id).catch((err) =>
              console.error("❌ Error updating last_seen:", err)
            );
            broadcast({
              type: "status",
              message: `${ws.user.username} left the chat`,
              users: getOnlineUsernames(),
            });
          }
        }
      });
    } catch (err) {
      console.error("❌ WebSocket Auth Error:", err.message);
      ws.close(1008, "Invalid or expired token");
    }
  });
}
