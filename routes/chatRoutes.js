import express from "express";
import { pool } from "../db.js";
import { verifyToken } from "../middleware/authMiddleware.js";
import { areFriends } from "../models/friendModel.js";

const router = express.Router();

/**
 * Get full chat history between logged-in user and a friend.
 */
router.get("/history/:receiverId", verifyToken, async (req, res) => {
  const senderId = parseInt(req.user.id, 10);
  const receiverId = parseInt(req.params.receiverId, 10);

  if (!Number.isInteger(receiverId) || receiverId <= 0) {
    return res.status(400).json({ message: "Invalid receiver ID" });
  }

  if (senderId === receiverId) {
    return res.status(400).json({ message: "Invalid chat target" });
  }

  try {
    const friends = await areFriends(senderId, receiverId);
    if (!friends) {
      return res
        .status(403)
        .json({ message: "You can only view chat history with friends" });
    }

    const result = await pool.query(
      `
      SELECT
        m.id,
        m.sender_id,
        m.receiver_id,
        m.content,
        m.created_at,
        m.delivered,
        m.seen,
        s.username AS sender_name,
        r.username AS receiver_name
      FROM messages m
      JOIN users s ON m.sender_id = s.id
      JOIN users r ON m.receiver_id = r.id
      WHERE
        (m.sender_id = $1 AND m.receiver_id = $2)
        OR
        (m.sender_id = $2 AND m.receiver_id = $1)
      ORDER BY m.created_at ASC
      `,
      [senderId, receiverId]
    );

    return res.json({ messages: result.rows });
  } catch (err) {
    console.error("❌ Error fetching chat history:", err);
    return res.status(500).json({ message: "Error fetching chat history" });
  }
});

export default router;
