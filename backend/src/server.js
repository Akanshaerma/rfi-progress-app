const express = require("express");
const cors = require("cors");
require("dotenv").config();
const { initDb } = require("./db/init");
const rfiRoutes = require("./routes/rfiRoutes");

const app = express();
const corsOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors(
    corsOrigins.length > 0
      ? { origin: corsOrigins, credentials: true }
      : undefined
  )
);
app.use(express.json());

app.get("/", (req, res) => {
  res.json({ service: "rfi-progress-backend", status: "ok", health: "/api/health" });
});

app.use("/api", rfiRoutes);

app.use((err, req, res, next) => {
  const status = err.status || 500;
  res.status(status).json({
    error: err.message || "Internal Server Error",
    code: err.code || "INTERNAL_ERROR",
    gaps: err.gaps || undefined,
  });
});

const PORT = Number(process.env.PORT || 4000);

async function start() {
  await initDb();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`RFI Backend running on http://0.0.0.0:${PORT}`);
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = { app, start };
