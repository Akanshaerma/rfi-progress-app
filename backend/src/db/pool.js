const { Pool } = require("pg");

function shouldUseSsl(connectionString) {
  if (process.env.DB_SSL === "true") return true;
  if (process.env.DB_SSL === "false") return false;
  if (!connectionString) return false;
  if (/sslmode=require/i.test(connectionString)) return true;
  try {
    const { hostname } = new URL(connectionString);
    // Internal service hostnames (localhost, 127.0.0.1, db, Render dpg-xxx-a) have no dots; external cloud DBs do.
    return hostname.includes(".") && hostname !== "127.0.0.1";
  } catch {
    return false;
  }
}

const hasExplicitDbHost = Boolean(process.env.DB_HOST);
const useSsl = hasExplicitDbHost
  ? process.env.DB_SSL === "true"
  : shouldUseSsl(process.env.DATABASE_URL);

const poolConfig =
  !hasExplicitDbHost && process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      }
    : {
        host: process.env.DB_HOST || "127.0.0.1",
        port: Number(process.env.DB_PORT || 5435),
        user: process.env.DB_USER || "postgres",
        password: process.env.DB_PASSWORD || "postgres",
        database: process.env.DB_NAME || "rfi_db",
        ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      };

const pool = new Pool(poolConfig);

module.exports = { pool };
