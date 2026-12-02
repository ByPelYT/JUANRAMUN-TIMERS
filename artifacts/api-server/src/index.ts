import app from "./app";
import { logger } from "./lib/logger";
import { assertAuthConfiguration } from "./lib/auth";
import { seedInitialMUNData } from "./data/initial-mun-data";

const rawPort =
  process.env["API_PORT"] ?? process.env["PORT"] ?? "3001";

const port = Number(rawPort);

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function startServer(): Promise<void> {
  assertAuthConfiguration();
  await seedInitialMUNData();

  app.listen(port, "0.0.0.0", (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");
  });
}

void startServer().catch((err: unknown) => {
  logger.error({ err }, "Server startup failed");
  process.exitCode = 1;
});
