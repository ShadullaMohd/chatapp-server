import { pool } from "../db.js";

/**
 * Create users table and ensure required auth/presence columns exist.
 */
export async function createUserTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(100) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      email VARCHAR(255),
      is_verified BOOLEAN DEFAULT FALSE,
      otp_code VARCHAR(10),
      otp_expires_at TIMESTAMP,
      last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const columnsToAdd = [
    { name: "email", type: "VARCHAR(255)" },
    { name: "is_verified", type: "BOOLEAN DEFAULT FALSE" },
    { name: "otp_code", type: "VARCHAR(10)" },
    { name: "otp_expires_at", type: "TIMESTAMP" },
    { name: "last_seen", type: "TIMESTAMP DEFAULT CURRENT_TIMESTAMP" },
  ];

  for (const col of columnsToAdd) {
    await pool.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS ${col.name} ${col.type}`
    );
  }

  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)`
  );

  console.log("✅ User table and columns verified/created");
}

export async function addUser(username, hashedPassword, email, db = pool) {
  return db.query(
    "INSERT INTO users (username, password, email) VALUES ($1, $2, $3) RETURNING *",
    [username, hashedPassword, email.trim().toLowerCase()]
  );
}

export async function findUser(username) {
  const res = await pool.query("SELECT * FROM users WHERE username = $1", [
    username,
  ]);
  return res.rows[0];
}

export async function findUserByEmail(email) {
  const res = await pool.query(
    "SELECT * FROM users WHERE LOWER(email) = LOWER($1)",
    [email.trim()]
  );
  return res.rows[0];
}

export async function findUserById(id) {
  const res = await pool.query("SELECT * FROM users WHERE id = $1", [id]);
  return res.rows[0];
}

export async function updateUserOtp(email, otp, expiresAt, db = pool) {
  await db.query(
    "UPDATE users SET otp_code = $1, otp_expires_at = $2 WHERE LOWER(email) = LOWER($3)",
    [otp, expiresAt, email.trim()]
  );
}

export async function verifyUser(email) {
  await pool.query(
    "UPDATE users SET is_verified = TRUE, otp_code = NULL, otp_expires_at = NULL WHERE LOWER(email) = LOWER($1)",
    [email.trim()]
  );
}
