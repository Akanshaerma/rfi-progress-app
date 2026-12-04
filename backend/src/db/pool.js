const { Pool } = require("pg");

const hasExplicitDbHost = Boolean(process.env.DB_HOST);
const useSsl =
  process.env.DB_SSL === "true" ||
  (!hasExplicitDbHost &&
    Boolean(process.env.DATABASE_URL) &&
    !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) &&
    process.env.DB_SSL !== "false");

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
