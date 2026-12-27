import express from "express";
import { pool } from "../db.js";
import {
  sendFriendRequest,
  getFriendRequests,
  acceptFriendRequest,
  getFriendsList,
} from "../models/friendModel.js";
import { sendToUser } from "../websocket/socketServer.js";
import { verifyToken } from "../middleware/authMiddleware.js";

const router = express.Router();

router.use(verifyToken);

// Send a Friend Request
router.post("/add", async (req, res) => {
  const rawReceiverEmail = req.body?.receiverEmail;

  try {
    if (typeof rawReceiverEmail !== "string" || !rawReceiverEmail.trim()) {
      return res.status(400).json({ message: "Receiver email is required" });
    }

    const receiverEmail = rawReceiverEmail.trim().toLowerCase();
    const requesterId = req.user.id;

    const requester = await pool.query(
      "SELECT id, email, username FROM users WHERE id = $1",
      [requesterId]
    );
    const receiver = await pool.query(
      "SELECT id, email, username, is_verified FROM users WHERE LOWER(email) = $1",
      [receiverEmail]
    );

    if (requester.rowCount === 0) {
      return res.status(404).json({ message: "Requester not found" });
    }
    if (receiver.rowCount === 0 || !receiver.rows[0].is_verified) {
      return res.status(404).json({ message: "Receiver not found" });
    }

    const receiverId = receiver.rows[0].id;

    if (requesterId === receiverId) {
      return res.status(400).json({ message: "You cannot add yourself" });
    }

    const existing = await pool.query(
      `SELECT 1 FROM friends
       WHERE (requester_id = $1 AND receiver_id = $2)
          OR (requester_id = $2 AND receiver_id = $1)`,
      [requesterId, receiverId]
    );
    if (existing.rowCount > 0) {
      return res
        .status(400)
        .json({ message: "Friend request already exists or already friends" });
    }

    const result = await sendFriendRequest(requesterId, receiverId);
    if (result.rowCount === 0) {
      return res.status(400).json({ message: "Failed to send request" });
    }

    sendToUser(receiverId, {
      type: "friend_request",
      id: result.rows[0].id,
      from: requester.rows[0].username,
      username: requester.rows[0].username,
      email: requester.rows[0].email,
      message: `${requester.rows[0].username} sent you a friend request!`,
    });

    return res
      .status(201)
      .json({ message: "✅ Friend request sent successfully" });
  } catch (err) {
    console.error("❌ Error sending friend request:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

// Get Pending Friend Requests
router.get("/requests/:userId", async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId !== req.user.id) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const requests = await getFriendRequests(userId);
    return res.json(requests);
  } catch (err) {
    console.error("❌ Error fetching friend requests:", err);
    return res.status(500).json({ message: "Failed to fetch requests" });
  }
});

// Accept Friend Request
router.post("/accept/:requestId", async (req, res) => {
  try {
    const requestId = parseInt(req.params.requestId, 10);
    if (!Number.isInteger(requestId)) {
      return res.status(400).json({ message: "Valid request ID is required" });
    }

    const accepted = await acceptFriendRequest(requestId, req.user.id);
    if (!accepted) {
      return res
        .status(404)
        .json({ message: "Friend request not found or already handled" });
    }

    const { requester_id, receiver_id } = accepted;
    const receiver = await pool.query(
      "SELECT username FROM users WHERE id = $1",
      [receiver_id]
    );
    const receiverName = receiver.rows[0]?.username;

    sendToUser(requester_id, {
      type: "friend_accepted",
      from: receiverName,
      fromId: receiver_id,
      message: `${receiverName} accepted your friend request!`,
    });

    return res.json({ message: "✅ Friend request accepted", accepted });
  } catch (err) {
    console.error("❌ Error accepting friend request:", err);
    return res.status(500).json({ message: "Failed to accept request" });
  }
});

// Get Friends List
router.get("/list/:userId", async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId !== req.user.id) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const friends = await getFriendsList(userId);
    return res.json(friends);
  } catch (err) {
    console.error("❌ Error fetching friends list:", err);
    return res.status(500).json({ message: "Failed to fetch friends list" });
  }
});

// Reject Friend Request
router.post("/reject/:requestId", async (req, res) => {
  try {
    const requestId = parseInt(req.params.requestId, 10);
    if (!Number.isInteger(requestId)) {
      return res.status(400).json({ message: "Valid request ID is required" });
    }

    const result = await pool.query(
      "DELETE FROM friends WHERE id = $1 AND receiver_id = $2 AND status = 'pending' RETURNING *",
      [requestId, req.user.id]
    );

    if (result.rowCount === 0) {
      return res
        .status(404)
        .json({ message: "Request not found or already handled" });
    }

    return res.json({
      message: "🚫 Friend request rejected",
      rejected: result.rows[0],
    });
  } catch (err) {
    console.error("❌ Error rejecting friend request:", err);
    return res.status(500).json({ message: "Failed to reject request" });
  }
});

// Unfriend (with real-time update)
router.delete("/remove/:userId/:friendId", async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  const friendId = parseInt(req.params.friendId, 10);

  try {
    if (!Number.isInteger(userId) || !Number.isInteger(friendId)) {
      return res.status(400).json({ message: "Valid user IDs are required" });
    }

    if (userId !== req.user.id) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const result = await pool.query(
      `DELETE FROM friends
       WHERE (requester_id = $1 AND receiver_id = $2)
          OR (requester_id = $2 AND receiver_id = $1)
       RETURNING requester_id, receiver_id`,
      [userId, friendId]
    );

    if (result.rowCount === 0) {
      return res
        .status(404)
        .json({ message: "Not friends or already removed" });
    }

    const requester = await pool.query(
      "SELECT username FROM users WHERE id = $1",
      [userId]
    );
    const receiver = await pool.query(
      "SELECT username FROM users WHERE id = $1",
      [friendId]
    );

    const requesterName = requester.rows[0]?.username;
    const receiverName = receiver.rows[0]?.username;

    sendToUser(friendId, {
      type: "friend_removed",
      from: requesterName,
      removedById: userId,
      removedUserId: friendId,
      friendUsername: requesterName,
      message: `${requesterName} unfriended you.`,
    });

    sendToUser(userId, {
      type: "friend_removed",
      from: receiverName,
      removedById: userId,
      removedUserId: friendId,
      friendUsername: receiverName,
      message: `You unfriended ${receiverName}.`,
    });

    return res.json({ message: "🗑️ Unfriended successfully" });
  } catch (err) {
    console.error("❌ Error unfriending:", err);
    return res.status(500).json({ message: "Failed to unfriend" });
  }
});

export default router;
