import { pool } from "../db.js";
import { createUserTable } from "./userModel.js";
import { createFriendTable } from "./friendModel.js";
import { createMessageTable } from "./messageModel.js";

/**
 * Create and migrate all required database tables before accepting traffic.
 */
export const initializeDatabase = async () => {
  await createUserTable();
  await createFriendTable();
  await createMessageTable();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS groups (
      id SERIAL PRIMARY KEY,
      name VARCHAR(50) UNIQUE NOT NULL
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS group_members (
      group_id INT REFERENCES groups(id) ON DELETE CASCADE,
      user_id INT REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  console.log("✅ Database tables checked/created successfully!");
};
