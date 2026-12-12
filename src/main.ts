import express, { Request, Response } from "express";
import cors from "cors";
import { Actor, log } from "apify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod";
import {
  fetchCompanySubmissions,
  fetchInsiderForm4Report,
  fetchXbrlFinancials,
  searchSecEftsFilings
} from "./edgarClient.js";

await Actor.init();

async function chargeToolCall(
  eventName: "tool-call" | "batch-analysis" = "tool-call",
  requestId?: string
): Promise<void> {
  if (Actor.isAtHome() || process.env.APIFY_TOKEN) {
    const result = await Actor.charge({
      eventName,
      ...(requestId ? { requestId, idempotencyKey: requestId } : {})
    });
    if (result && typeof result.chargedCount === "number" && result.chargedCount === 0) {
      throw new Error("Apify pay-per-event charge limit reached.");
    }
  }
}

export function createMcpServer(actorRequestId?: string): McpServer {
  const server = new McpServer(
    { name: "sec-edgar-intel-mcp", version: "1.0.0" },
    { capabilities: { logging: {} } }
  );

  server.registerTool(
    "lookup_sec_company_and_filings",
    {
      description:
        "Resolve any US public company by ticker, 10-digit CIK, or name and return official SEC metadata (SIC code, exchange, fiscal year end) plus recent filings (10-K, 10-Q, 8-K, Form 4, S-1, etc.) with direct SEC Archive URLs.",
      inputSchema: {
        company: z.string().describe("Ticker symbol (e.g. 'AAPL', 'NVDA'), 10-digit CIK, or company name"),
        forms: z
          .array(z.string())
          .optional()
          .describe("Optional form types filter, e.g. ['10-K', '10-Q', '8-K']"),
        limit: z.number().int().min(1).max(50).optional().describe("Max recent filings to return (default 15)")
      }
    },
    async ({ company, forms, limit = 15 }) => {
      const result = await fetchCompanySubmissions(company, forms, limit);
      await chargeToolCall("tool-call", actorRequestId);
      return {
        content: [
          {
            type: "text",
            text: `${result.name} (CIK ${result.cik10}, tickers: ${result.tickers.join(", ") || "N/A"}): returned ${result.recentFilings.length} recent SEC filings.`
          }
        ],
        structuredContent: result as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "get_xbrl_financial_metrics",
    {
      description:
        "Extract clean multi-period US GAAP XBRL financials (Revenue, Operating Income, Net Income, Diluted EPS, Operating Cash Flow, Cash, Assets, Liabilities, Equity) and computed margins/ROE/leverage from SEC 10-K or 10-Q filings (handles ASC 606 tag transitions & excludes YTD contamination).",
      inputSchema: {
        company: z.string().describe("Ticker symbol (e.g. 'AAPL', 'MSFT', 'PLTR'), CIK, or company name"),
        periodType: z
          .enum(["annual", "quarterly"])
          .optional()
          .describe("'annual' (10-K/20-F) or 'quarterly' (10-Q standalone quarters). Default 'annual'."),
        limit: z.number().int().min(1).max(20).optional().describe("Number of historical periods to return (default 6)")
      }
    },
    async ({ company, periodType = "annual", limit = 6 }) => {
      const report = await fetchXbrlFinancials(company, periodType, limit);
      await chargeToolCall("batch-analysis", actorRequestId);
      const latest = report.periods[0];
      const summaryLine = latest
        ? `latest ${latest.periodEnd}: revenue=${latest.revenue ?? "N/A"}, netIncome=${latest.netIncome ?? "N/A"}, netMargin=${latest.netMarginPct ?? "N/A"}%`
        : "no matching GAAP periods found";
      return {
        content: [
          {
            type: "text",
            text: `${report.entityName} (${periodType}, ${report.periods.length} periods): ${summaryLine}.`
          }
        ],
        structuredContent: report as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "get_insider_form4_trades",
    {
      description:
        "Fetch and parse raw SEC Form 4 XML insider filings for any public company, distinguishing open-market purchases (P) and sales (S) from awards/tax withholdings, including executive titles, Rule 10b5-1 plan flags, prices, share totals, and net insider dollar flow.",
      inputSchema: {
        company: z.string().describe("Ticker symbol (e.g. 'NVDA', 'AAPL'), CIK, or company name"),
        maxFilings: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("Maximum recent Form 4 XML filings to fetch and parse (default 8)")
      }
    },
    async ({ company, maxFilings = 8 }) => {
      const report = await fetchInsiderForm4Report(company, maxFilings);
      await chargeToolCall("batch-analysis", actorRequestId);
      return {
        content: [
          {
            type: "text",
            text: `${report.entityName}: parsed ${report.filingsParsed} Form 4 filings (${report.transactions.length} transactions). Open-market buys=$${report.openMarketPurchaseUsd.toLocaleString()}, sells=$${report.openMarketSaleUsd.toLocaleString()}, net=$${report.netInsiderFlowUsd.toLocaleString()}.`
          }
        ],
        structuredContent: report as unknown as Record<string, unknown>
      };
    }
  );

  server.registerTool(
    "search_sec_filings_and_form_d",
    {
      description:
        "Full-text search across SEC EDGAR filings via EFTS (e.g. Form D private startup fundraising rounds, S-1 IPOs, 8-K M&A/earnings events, or 10-K risk disclosures) with date ranges and direct EDGAR filing index URLs.",
      inputSchema: {
        query: z.string().optional().describe("Full-text keyword or phrase, e.g. '\"artificial intelligence\"' or 'NVIDIA'"),
        forms: z
          .array(z.string())
          .optional()
          .describe("Form codes to filter, e.g. ['D', 'D/A'] for private startup raises, ['8-K'], or ['S-1']"),
        startDate: z.string().optional().describe("Optional start date YYYY-MM-DD"),
        endDate: z.string().optional().describe("Optional end date YYYY-MM-DD"),
        limit: z.number().int().min(1).max(50).optional().describe("Max hits returned (default 20)")
      }
    },
    async ({ query, forms, startDate, endDate, limit = 20 }) => {
      const result = await searchSecEftsFilings({ query, forms, startDate, endDate, limit });
      await chargeToolCall("tool-call", actorRequestId);
      return {
        content: [
          {
            type: "text",
            text: `SEC EDGAR EFTS matched ${result.totalHits} filings; returned top ${result.hits.length}.`
          }
        ],
        structuredContent: result as unknown as Record<string, unknown>
      };
    }
  );

  return server;
}

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use(
    cors({
      origin: "*",
      exposedHeaders: ["Mcp-Session-Id"]
    })
  );

  app.get("/", (req: Request, res: Response) => {
    if (req.headers["x-apify-container-server-readiness-probe"]) {
      res.status(200).end("ok\n");
      return;
    }
    res.json({
      name: "sec-edgar-intel-mcp",
      status: "ready",
      mcpPath: "/mcp"
    });
  });

  app.post("/mcp", async (req: Request, res: Response) => {
    const rawReqId = req.headers["x-actor-request-id"];
    const actorRequestId = typeof rawReqId === "string" ? rawReqId : undefined;
    const server = createMcpServer(actorRequestId);
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (error) {
      log.error("Error handling MCP request", { error: String(error) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null
        });
      }
    }
  });

  app.get("/mcp", (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null
    });
  });

  app.delete("/mcp", (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null
    });
  });

  return app;
}

const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.js"));

if (isDirectEntry) {
  if (Actor.isAtHome() && process.env.APIFY_META_ORIGIN !== "STANDBY") {
    log.info("Actor launched outside Standby mode; writing MCP instructions to OUTPUT and exiting cleanly.");
    await Actor.setValue("OUTPUT", {
      status: "Standby MCP Server Ready",
      mcpPath: "/mcp",
      note: "Connect via Apify Standby Streamable HTTP MCP URL."
    });
    await Actor.exit();
  } else {
    const PORT = process.env.APIFY_CONTAINER_PORT ? parseInt(process.env.APIFY_CONTAINER_PORT, 10) : 3000;
    const app = createApp();
    app.listen(PORT, () => {
      log.info(`SEC EDGAR Intel MCP Server listening on port ${PORT}`);
    });
  }
}
