import { createServer } from "node:net";

export function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

export async function waitForHttp(
  url: string,
  timeoutMs: number,
  retryMs = 100,
  requestTimeoutMs = 1000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
      if (response.ok) return;
    } catch {
      // Le serveur peut encore être en train de démarrer.
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  throw new Error(`Serveur local indisponible : ${url}`);
}
