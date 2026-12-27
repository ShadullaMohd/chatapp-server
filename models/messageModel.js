import { pool } from "../db.js";

/**
 * Create messages table and ensure delivery/read-receipt columns exist.
 */
export const createMessageTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      sender_id INT REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INT REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      delivered BOOLEAN DEFAULT FALSE,
      seen BOOLEAN DEFAULT FALSE
    );
  `);

  await pool.query(
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivered BOOLEAN DEFAULT FALSE;`
  );
  await pool.query(
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS seen BOOLEAN DEFAULT FALSE;`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(sender_id, receiver_id, created_at);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_messages_undelivered ON messages(receiver_id, delivered) WHERE delivered = FALSE;`
  );

  console.log("✅ Messages table ready");
};

export async function saveMessage(senderId, receiverId, content, delivered = false) {
  const result = await pool.query(
    `
      INSERT INTO messages (sender_id, receiver_id, content, created_at, delivered, seen)
      VALUES ($1, $2, $3, NOW(), $4, FALSE)
      RETURNING id, sender_id, receiver_id, content, created_at, delivered, seen;
    `,
    [senderId, receiverId, content, delivered]
  );
  return result.rows[0];
}

export async function getRecentMessages(limit = 50) {
  const result = await pool.query(
    `
      SELECT m.*, u.username AS sender_name
      FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.receiver_id IS NULL
      ORDER BY m.created_at ASC
      LIMIT $1;
    `,
    [limit]
  );
  return result.rows;
}

export async function getPrivateMessages(userA, userB, limit = 100) {
  const result = await pool.query(
    `
      SELECT
        m.id,
        m.sender_id,
        m.receiver_id,
        u.username AS sender_name,
        m.content,
        m.created_at,
        m.delivered,
        m.seen
      FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE
        (m.sender_id = $1 AND m.receiver_id = $2)
        OR (m.sender_id = $2 AND m.receiver_id = $1)
      ORDER BY m.created_at ASC
      LIMIT $3;
    `,
    [userA, userB, limit]
  );
  return result.rows;
}

export async function markAsDelivered(messageId, receiverId = null) {
  if (receiverId !== null) {
    const res = await pool.query(
      `UPDATE messages
       SET delivered = TRUE
       WHERE id = $1 AND receiver_id = $2
       RETURNING sender_id;`,
      [messageId, receiverId]
    );
    return res.rows[0]?.sender_id ?? null;
  }

  const res = await pool.query(
    `UPDATE messages SET delivered = TRUE WHERE id = $1 RETURNING sender_id;`,
    [messageId]
  );
  return res.rows[0]?.sender_id ?? null;
}

export async function markAsSeen(senderId, receiverId) {
  const res = await pool.query(
    `UPDATE messages
     SET seen = TRUE, delivered = TRUE
     WHERE sender_id = $1 AND receiver_id = $2 AND seen = FALSE
     RETURNING id;`,
    [senderId, receiverId]
  );
  return res.rows.map((r) => r.id);
}

export async function getLastSeen(userId) {
  const res = await pool.query(`SELECT last_seen FROM users WHERE id = $1;`, [
    userId,
  ]);
  return res.rows[0]?.last_seen || null;
}

export async function updateLastSeen(userId) {
  await pool.query(`UPDATE users SET last_seen = NOW() WHERE id = $1;`, [
    userId,
  ]);
}
