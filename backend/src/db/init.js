const fs = require("fs");
const path = require("path");
const { pool } = require("./pool");

async function initDb() {
  const schemaSql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schemaSql);
  if (process.env.SEED_DB !== "false") {
    const seedSql = fs.readFileSync(path.join(__dirname, "seed.sql"), "utf8");
    await pool.query(seedSql);
  }
  await pool.query(
    `SELECT setval(
       'rfi_number_seq',
       GREATEST(
         COALESCE((SELECT MAX(id) FROM rfis), 0) + 1,
         (SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM rfi_number_seq)
       ),
       false
     )`
  );
}

module.exports = { initDb };
