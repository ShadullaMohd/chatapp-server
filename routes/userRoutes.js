import express from "express";
import { pool } from "../db.js";
import { verifyToken } from "../middleware/authMiddleware.js";
import { areFriends } from "../models/friendModel.js";

const router = express.Router();

router.use(verifyToken);

// Get Last Seen info by username (self or friend only)
router.get("/lastSeen/:username", async (req, res) => {
  const { username } = req.params;
  try {
    const result = await pool.query(
      "SELECT id, last_seen FROM users WHERE username = $1",
      [username]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    const target = result.rows[0];
    if (
      target.id !== req.user.id &&
      !(await areFriends(req.user.id, target.id))
    ) {
      return res.status(403).json({ message: "Forbidden" });
    }

    return res.json({ last_seen: target.last_seen });
  } catch (err) {
    console.error("❌ Error fetching last seen:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

export default router;
