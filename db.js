import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool, Client } = pg;

const connectionString = process.env.DATABASE_URL?.trim();

function resolveSsl(host) {
  const isLocalHost = ["localhost", "127.0.0.1"].includes(host);
  const useSsl =
    process.env.DB_SSL === "true" ||
    (process.env.DB_SSL !== "false" && !isLocalHost);

  return useSsl
    ? {
        require: true,
        rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === "true",
      }
    : false;
}

let poolConfig;

if (connectionString) {
  let host = "";
  try {
    host = new URL(connectionString).hostname;
  } catch {
    throw new Error("Invalid DATABASE_URL environment variable");
  }

  poolConfig = {
    connectionString,
    ssl: resolveSsl(host),
  };
} else {
  const dbName = process.env.DB_NAME;
  if (!dbName || !/^[a-zA-Z0-9_-]+$/.test(dbName)) {
    throw new Error("Invalid or missing DB_NAME environment variable");
  }

  const sslConfig = resolveSsl(process.env.DB_HOST);

  async function ensureDatabaseExists() {
    const client = new Client({
      user: process.env.DB_USER,
      password: process.env.DB_PASS,
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 5432,
      database: "postgres",
      ssl: sslConfig,
    });

    try {
      await client.connect();

      const res = await client.query(
        "SELECT 1 FROM pg_database WHERE datname = $1",
        [dbName]
      );
      if (res.rowCount === 0) {
        await client.query(`CREATE DATABASE "${dbName}"`);
        console.log(`✅ Database "${dbName}" created successfully!`);
      } else {
        console.log(`✅ Database "${dbName}" already exists.`);
      }
    } catch (err) {
      console.error("❌ Error ensuring database exists:", err.message);
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (process.env.DB_SKIP_CREATE !== "true") {
    await ensureDatabaseExists();
  }

  poolConfig = {
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 5432,
    database: dbName,
    ssl: sslConfig,
  };
}

export const pool = new Pool(poolConfig);
