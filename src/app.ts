import express from "express";
import cors from "cors";
import executeRouter from "./routers/executeRouter.js";
import { notFound } from "./ErrorHandlers/not-found.js";
import { centralErrorHandler } from "./ErrorHandlers/centralErrorHandler.js";

const app = express();

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
    credentials: true,
  })
);
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api", executeRouter);

app.use(notFound);
app.use(centralErrorHandler);

export default app;
