import express from "express";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { verifyUser } from "../models/userModel.js";
import { sendOtpEmail } from "../utils/emailService.js";
import { verifyToken } from "../middleware/authMiddleware.js";
import { pool } from "../db.js";

dotenv.config();

const router = express.Router();

const OTP_TTL_MS = 15 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_RESENDS_PER_WINDOW = 5;
const MAX_VERIFY_ATTEMPTS = 5;

const resendTracker = new Map();
const verifyAttempts = new Map();

function generateOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

function checkResendLimit(email) {
  const now = Date.now();
  const entry = resendTracker.get(email);
  if (!entry || now - entry.windowStart > WINDOW_MS) {
    resendTracker.set(email, { windowStart: now, count: 1, lastSent: now });
    return { allowed: true };
  }
  if (now - entry.lastSent < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - entry.lastSent)) / 1000);
    return {
      allowed: false,
      status: 429,
      message: `Please wait ${waitSec}s before requesting another OTP.`,
    };
  }
  if (entry.count >= MAX_RESENDS_PER_WINDOW) {
    return {
      allowed: false,
      status: 429,
      message: "Too many OTP requests. Please try again later.",
    };
  }
  entry.count += 1;
  entry.lastSent = now;
  return { allowed: true };
}

/* =========================================================
   REGISTER (generate OTP and send to Gmail)
   ========================================================= */
router.post("/register", async (req, res) => {
  const rawUsername = req.body?.username;
  const rawEmail = req.body?.email;
  const password = req.body?.password;

  if (
    typeof rawUsername !== "string" ||
    typeof rawEmail !== "string" ||
    typeof password !== "string"
  ) {
    return res
      .status(400)
      .json({ message: "Username, email, and password are required." });
  }

  const username = rawUsername.trim();
  const email = rawEmail.trim().toLowerCase();

  if (!username || !email || !password) {
    return res
      .status(400)
      .json({ message: "Username, email, and password are required." });
  }

  if (!email.endsWith("@gmail.com")) {
    return res.status(400).json({ message: "Only Gmail accounts are allowed." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id, username, email, is_verified
       FROM users
       WHERE LOWER(email) = $1 OR username = $2`,
      [email, username]
    );

    const sameEmailRow = existing.rows.find(
      (r) => r.email?.toLowerCase() === email
    );
    const sameUsernameRow = existing.rows.find((r) => r.username === username);

    if (sameEmailRow?.is_verified) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "User already exists" });
    }

    if (
      sameUsernameRow &&
      sameUsernameRow.email?.toLowerCase() !== email
    ) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "Username is already taken" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const otp = generateOtp();
    const expires = new Date(Date.now() + OTP_TTL_MS);

    if (sameEmailRow) {
      await client.query(
        `UPDATE users
         SET username = $1, password = $2, otp_code = $3, otp_expires_at = $4
         WHERE id = $5`,
        [username, hashed, otp, expires, sameEmailRow.id]
      );
    } else {
      await client.query(
        `INSERT INTO users (username, password, email, otp_code, otp_expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [username, hashed, email, otp, expires]
      );
    }

    await sendOtpEmail(email, username, otp);
    await client.query("COMMIT");

    resendTracker.set(email, {
      windowStart: Date.now(),
      count: 1,
      lastSent: Date.now(),
    });

    return res
      .status(201)
      .json({ message: "OTP sent to your Gmail. Please verify." });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("❌ Error in register:", err);
    if (err.message === "Failed to send OTP email" || err.message === "BREVO_API_KEY is not configured") {
      return res
        .status(502)
        .json({ message: "Failed to send OTP email. Please try again." });
    }
    if (err.code === "23505") {
      return res.status(400).json({ message: "Username or email already exists" });
    }
    return res.status(500).json({ message: "Registration failed" });
  } finally {
    client.release();
  }
});

/* =========================================================
   VERIFY OTP
   ========================================================= */
router.post("/verify-otp", async (req, res) => {
  const rawEmail = req.body?.email;
  const rawOtp = req.body?.otp;

  if (typeof rawEmail !== "string" || typeof rawOtp !== "string") {
    return res.status(400).json({ message: "Email and OTP are required" });
  }

  const email = rawEmail.trim().toLowerCase();
  const otp = rawOtp.trim();

  if (!email || !otp) {
    return res.status(400).json({ message: "Email and OTP are required" });
  }

  try {
    const now = Date.now();
    const attemptState = verifyAttempts.get(email);
    if (attemptState && now - attemptState.windowStart <= WINDOW_MS && attemptState.count >= MAX_VERIFY_ATTEMPTS) {
      return res
        .status(429)
        .json({ message: "Too many failed OTP attempts. Please request a new OTP." });
    }

    const userResult = await pool.query(
      "SELECT * FROM users WHERE LOWER(email) = $1",
      [email]
    );
    if (userResult.rowCount === 0) {
      return res.status(400).json({ message: "User not found" });
    }

    const user = userResult.rows[0];
    if (user.is_verified) {
      return res.status(400).json({ message: "Already verified" });
    }

    if (!user.otp_code || !user.otp_expires_at) {
      return res.status(400).json({ message: "No active OTP. Please request a new one." });
    }

    if (new Date() > new Date(user.otp_expires_at)) {
      return res.status(400).json({ message: "OTP expired" });
    }

    if (user.otp_code !== otp) {
      const nextCount =
        attemptState && now - attemptState.windowStart <= WINDOW_MS
          ? attemptState.count + 1
          : 1;
      verifyAttempts.set(email, {
        windowStart: attemptState && now - attemptState.windowStart <= WINDOW_MS ? attemptState.windowStart : now,
        count: nextCount,
      });

      if (nextCount >= MAX_VERIFY_ATTEMPTS) {
        await pool.query(
          "UPDATE users SET otp_code = NULL, otp_expires_at = NULL WHERE id = $1",
          [user.id]
        );
        return res
          .status(429)
          .json({ message: "Too many failed OTP attempts. Please request a new OTP." });
      }

      return res.status(400).json({ message: "Invalid OTP" });
    }

    verifyAttempts.delete(email);
    resendTracker.delete(email);
    await verifyUser(email);
    return res.json({ message: "Email verified. You can now log in." });
  } catch (err) {
    console.error("❌ Error verifying OTP:", err);
    return res.status(500).json({ message: "Failed to verify OTP" });
  }
});

/* =========================================================
   LOGIN (by Gmail)
   ========================================================= */
router.post("/login", async (req, res) => {
  const rawEmail = req.body?.email;
  const password = req.body?.password;

  if (typeof rawEmail !== "string" || typeof password !== "string") {
    return res
      .status(400)
      .json({ message: "Email and password are required" });
  }

  const email = rawEmail.trim().toLowerCase();

  try {
    if (!email || !password) {
      return res
        .status(400)
        .json({ message: "Email and password are required" });
    }

    const userResult = await pool.query(
      "SELECT * FROM users WHERE LOWER(email) = $1",
      [email]
    );
    if (userResult.rowCount === 0) {
      return res.status(400).json({ message: "User not found" });
    }

    const user = userResult.rows[0];

    if (!user.is_verified) {
      return res
        .status(400)
        .json({ message: "Please verify your email first." });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Wrong password" });
    }

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username || user.email,
        email: user.email,
      },
      process.env.JWT_SECRET,
      { expiresIn: "5h" }
    );

    return res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
      },
    });
  } catch (err) {
    console.error("❌ Error in login:", err);
    return res.status(500).json({ message: "Login failed" });
  }
});

/* =========================================================
   SEND OTP AGAIN
   ========================================================= */
router.post("/send-otp", async (req, res) => {
  const rawEmail = req.body?.email;
  if (typeof rawEmail !== "string" || !rawEmail.trim()) {
    return res.status(400).json({ message: "Email is required" });
  }

  const email = rawEmail.trim().toLowerCase();

  try {
    const userResult = await pool.query(
      "SELECT id, username, is_verified FROM users WHERE LOWER(email) = $1",
      [email]
    );
    if (userResult.rowCount === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    const user = userResult.rows[0];
    if (user.is_verified) {
      return res.status(400).json({ message: "Account is already verified" });
    }

    const limit = checkResendLimit(email);
    if (!limit.allowed) {
      return res.status(limit.status).json({ message: limit.message });
    }

    const otp = generateOtp();
    const expires = new Date(Date.now() + OTP_TTL_MS);

    await pool.query(
      "UPDATE users SET otp_code = $1, otp_expires_at = $2 WHERE id = $3",
      [otp, expires, user.id]
    );
    await sendOtpEmail(email, user.username, otp);
    verifyAttempts.delete(email);

    return res.json({ message: "OTP sent successfully" });
  } catch (err) {
    console.error("❌ Error in send-otp:", err);
    return res.status(500).json({ message: "Failed to send OTP" });
  }
});

/* =========================================================
   FETCH VERIFIED USERS (Authenticated)
   ========================================================= */
router.get("/users", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, username FROM users WHERE is_verified = TRUE ORDER BY username ASC"
    );
    return res.json(result.rows);
  } catch (err) {
    console.error("❌ Error fetching users:", err);
    return res.status(500).json({ message: "Failed to fetch users" });
  }
});

export default router;
