const express = require("express");
const cors = require("cors");
require("dotenv").config();
const { initDb } = require("./db/init");
const rfiRoutes = require("./routes/rfiRoutes");

const app = express();
app.use(cors());
app.use(express.json());

app.use("/api", rfiRoutes);

app.use((err, req, res, next) => {
  const status = err.status || 500;
  res.status(status).json({
    error: err.message || "Internal Server Error",
    code: err.code || "INTERNAL_ERROR",
    gaps: err.gaps || undefined,
  });
});

const PORT = process.env.PORT || 4000;

async function start() {
  await initDb();
  app.listen(PORT, () => {
    console.log(`RFI Backend running on http://localhost:${PORT}`);
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = { app, start };
