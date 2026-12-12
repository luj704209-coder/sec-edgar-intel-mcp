# SEC EDGAR XBRL, Form 4 Insiders & Form D Startup Filings MCP (`sec-edgar-intel-mcp`)

Stateless, zero-scraper **Apify Standby MCP Server** (`Streamable HTTP` at `/mcp`, Pay-Per-Event ready) giving AI financial analysts, quant researchers, and VC/startup deal-sourcing agents direct access to official SEC EDGAR JSON & XML APIs.

## Tools Exposed
1. **`lookup_sec_company_and_filings`**: Resolve any company by US ticker, 10-digit CIK, or name; returns SIC industry, exchange, fiscal year end, and recent filings (`10-K`, `10-Q`, `8-K`, `4`, `S-1`, `D`) with direct SEC Archive URLs.
2. **`get_xbrl_financial_metrics`**: Extracts multi-period `us-gaap` financials (Revenue, Operating Income, Net Income, Diluted EPS, Operating Cash Flow, Cash, Assets, Liabilities, Equity) plus computed margins, ROE, and debt-to-assets ratios. Handles ASC 606 revenue tag migrations (`RevenueFromContractWithCustomerExcludingAssessedTax` vs legacy `Revenues`) and isolates standalone quarterly durations from YTD figures.
3. **`get_insider_form4_trades`**: Fetches and parses raw SEC Form 4 XML filings, separating open-market purchases (`P`) and sales (`S`) from routine awards (`A`) or tax withholdings (`F`), including officer titles, Rule 10b5-1 trading plan flags, share prices, USD values, and net insider flow.
4. **`search_sec_filings_and_form_d`**: Full-text search via SEC EDGAR EFTS (`efts.sec.gov`) for private startup Form D raises, 8-K events, S-1 IPOs, and 10-K disclosures.

## Pricing (Pay-Per-Event)
- `$0.05` per standard tool call (`tool-call`: company filing lookup, EFTS Form D/8-K/S-1 search) and `$0.15` per normalized XBRL/XML report (`batch-analysis`: multi-period XBRL financials, Form 4 XML insider trade parsing), configured in `.actor/pay_per_event.json`.

## Local Development & Verification
```bash
npm install
npm run build
npm test
npm run start:prod
```
Endpoint: `POST http://127.0.0.1:3000/mcp` (`Streamable HTTP`, stateless JSON-RPC).
