import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer, IncomingMessage, ServerResponse } from "http";
import { z } from "zod";

const BASE_URL = process.env.WEATHERAI_BASE_URL ?? "https://api.weatherai.io";
const PORT = parseInt(process.env.PORT ?? "3000", 10);

/**
 * Resolve the WeatherAI API key to use for upstream calls.
 *
 * Priority:
 *   1. Per-request key  — allows multi-tenant deployments (each caller supplies their own key)
 *   2. WEATHERAI_API_KEY env var — allows single-tenant deployment: set once, proxy all requests
 *
 * Usage (single-tenant):
 *   WEATHERAI_API_KEY=your_key npm start
 *
 * Usage (multi-tenant): clients pass their own key via ?apiKey=, X-API-Key, or Bearer token.
 */
function resolveApiKey(req: IncomingMessage): string | undefined {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const queryKey = url.searchParams.get("apiKey");
  if (queryKey) return queryKey;

  const header = req.headers["x-api-key"];
  if (typeof header === "string") return header;

  const auth = req.headers["authorization"];
  if (typeof auth === "string" && auth.startsWith("Bearer ")) return auth.slice(7).trim();

  return process.env.WEATHERAI_API_KEY;
}

function extractErrorMessage(body: unknown, status: number): string {
  if (body !== null && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (typeof obj["error"] === "string") return obj["error"];
    if (typeof obj["message"] === "string") return obj["message"];
  }
  return `HTTP ${status}`;
}

function createWeatherMcpServer(apiKey: string): McpServer {
  const server = new McpServer({ name: "WeatherAI", version: "1.0.0" });

  const headers = {
    "X-API-Key": apiKey,
    "Content-Type": "application/json",
    "X-Call-Source": "mcp",
  };

  async function get(path: string, params: Record<string, string | undefined> = {}): Promise<string> {
    const url = new URL(`${BASE_URL}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, v);
    }
    const res = await fetch(url.toString(), { headers });
    const body: unknown = await res.json();
    if (!res.ok) throw new Error(extractErrorMessage(body, res.status));
    return JSON.stringify(body, null, 2);
  }

  async function post(path: string, body: Record<string, unknown>): Promise<string> {
    const url = `${BASE_URL}${path}`;
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const data: unknown = await res.json();
    if (!res.ok) throw new Error(extractErrorMessage(data, res.status));
    return JSON.stringify(data, null, 2);
  }

  // ── 1. Current Weather ──────────────────────────────────────────────────────
  server.tool(
    "get_current_weather",
    "Get real-time current weather conditions for any location. Returns temperature, feels-like, humidity, wind, UV index, visibility, and more.",
    {
      location: z.string().describe("City name, US zip, UK postcode, lat/lon, or IP address. E.g. 'London', '10001', '51.5,-0.1'"),
      units: z.enum(["metric", "imperial"]).optional().describe("Temperature/wind units. Default: metric"),
    },
    async ({ location, units }) => ({
      content: [{ type: "text", text: await get("/v1/current", { q: location, units }) }],
    }),
  );

  // ── 2. Weather Forecast ─────────────────────────────────────────────────────
  server.tool(
    "get_weather_forecast",
    "Get a weather forecast for up to 14 days including daily summaries, hourly data, rain chance, and UV index.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
      days: z.number().int().min(1).max(14).optional().describe("Number of forecast days (1-14). Default: 3"),
      units: z.enum(["metric", "imperial"]).optional().describe("Temperature/wind units. Default: metric"),
    },
    async ({ location, days, units }) => ({
      content: [{ type: "text", text: await get("/v1/forecast", { q: location, days: days?.toString(), units }) }],
    }),
  );

  // ── 3. Historical Weather ───────────────────────────────────────────────────
  server.tool(
    "get_historical_weather",
    "Retrieve historical weather data for any past date. Useful for event planning retrospectives, insurance claims, and climate analysis.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
      date: z.string().describe("Date in YYYY-MM-DD format. Must be a past date."),
      units: z.enum(["metric", "imperial"]).optional().describe("Temperature/wind units. Default: metric"),
    },
    async ({ location, date, units }) => ({
      content: [{ type: "text", text: await get("/v1/history", { q: location, dt: date, units }) }],
    }),
  );

  // ── 4. Future Weather ───────────────────────────────────────────────────────
  server.tool(
    "get_future_weather",
    "Get future weather predictions from 14 to 300 days ahead. Premium endpoint — costs 2 credits per request.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
      start_date: z.string().describe("Start date in YYYY-MM-DD format (14-300 days from today)"),
      end_date: z.string().optional().describe("End date in YYYY-MM-DD format. Max 30 days per request."),
      units: z.enum(["metric", "imperial"]).optional().describe("Temperature/wind units. Default: metric"),
    },
    async ({ location, start_date, end_date, units }) => ({
      content: [{ type: "text", text: await get("/v1/future", { q: location, dt: start_date, end_dt: end_date, units }) }],
    }),
  );

  // ── 5. Air Quality ──────────────────────────────────────────────────────────
  server.tool(
    "get_air_quality",
    "Get real-time air quality data including AQI, PM2.5, PM10, CO, NO2, SO2, and O3 for any location.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
    },
    async ({ location }) => ({
      content: [{ type: "text", text: await get("/v1/airquality", { q: location }) }],
    }),
  );

  // ── 6. Weather Alerts ───────────────────────────────────────────────────────
  server.tool(
    "get_weather_alerts",
    "Get active weather warnings and alerts for a location (storms, floods, heat waves, etc.).",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
    },
    async ({ location }) => ({
      content: [{ type: "text", text: await get("/v1/alerts", { q: location }) }],
    }),
  );

  // ── 7. Astronomy Data ───────────────────────────────────────────────────────
  server.tool(
    "get_astronomy",
    "Get sunrise, sunset, moonrise, moonset, moon phase, and moon illumination for a location and date.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
      date: z.string().optional().describe("Date in YYYY-MM-DD format. Defaults to today."),
    },
    async ({ location, date }) => ({
      content: [{ type: "text", text: await get("/v1/astronomy", { q: location, dt: date }) }],
    }),
  );

  // ── 8. Solar Data ───────────────────────────────────────────────────────────
  server.tool(
    "get_solar_data",
    "Get solar irradiance and energy generation data for a location and date. Useful for solar panel planning and energy forecasting.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
      date: z.string().optional().describe("Date in YYYY-MM-DD format. Defaults to today."),
      units: z.enum(["metric", "imperial"]).optional().describe("Units. Default: metric"),
    },
    async ({ location, date, units }) => ({
      content: [{ type: "text", text: await get("/v1/solar", { q: location, dt: date, units }) }],
    }),
  );

  // ── 9. Timezone ─────────────────────────────────────────────────────────────
  server.tool(
    "get_timezone",
    "Get timezone information for any location, including UTC offset, local time, and DST status.",
    {
      location: z.string().describe("City name, zip/postcode, coordinates, or IP address"),
    },
    async ({ location }) => ({
      content: [{ type: "text", text: await get("/v1/timezone", { q: location }) }],
    }),
  );

  // ── 10. Location Search ─────────────────────────────────────────────────────
  server.tool(
    "search_locations",
    "Search for locations matching a query string. Returns up to 10 matching places with coordinates and country info.",
    {
      query: z.string().describe("Partial or full city/location name to search for"),
    },
    async ({ query }) => ({
      content: [{ type: "text", text: await get("/v1/search", { q: query }) }],
    }),
  );

  // ── 11. AI Natural-Language Weather Query ───────────────────────────────────
  server.tool(
    "ask_ai_weather",
    "Ask a free-text weather question in plain English. AI interprets your query, fetches the relevant data, and returns a natural-language answer plus raw weather JSON. Costs 2 premium credits per call.",
    {
      question: z.string().describe("A plain-English weather question. E.g. 'Will it rain in Tokyo next weekend?' or 'What was the weather like in Paris on Bastille Day 2023?'"),
    },
    async ({ question }) => ({
      content: [{ type: "text", text: await post("/v1/ai", { q: question }) }],
    }),
  );

  return server;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const apiKey = resolveApiKey(req);
  if (!apiKey) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "API key required. Use ?apiKey=, X-API-Key header, or Authorization: Bearer." }));
    return;
  }

  const mcpServer = createWeatherMcpServer(apiKey);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  let body = "";
  req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
  req.on("end", async () => {
    try {
      const parsed = body ? JSON.parse(body) : undefined;
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    } finally {
      await mcpServer.close().catch(() => {});
    }
  });
}

function main(): void {
  const httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (url.pathname === "/mcp") {
      handleRequest(req, res).catch(() => {});
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found. Use POST /mcp" }));
    }
  });

  httpServer.listen(PORT, () => {
    console.log(`WeatherAI MCP server listening on http://localhost:${PORT}/mcp`);
    console.log(`Pass your API key via ?apiKey=, X-API-Key header, or Authorization: Bearer`);
  });
}

void main();
