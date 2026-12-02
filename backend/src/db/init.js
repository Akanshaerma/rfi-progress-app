const fs = require("fs");
const path = require("path");
const { pool } = require("./pool");

async function initDb() {
  const schemaSql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  const seedSql = fs.readFileSync(path.join(__dirname, "seed.sql"), "utf8");
  await pool.query(schemaSql);
  await pool.query(seedSql);
}

module.exports = { initDb };
