import type {
  CompanySubmissionsSummary,
  EftsSearchHit,
  FilingRecord,
  FinancialPeriodRow,
  Form4SummaryReport,
  Form4TransactionRow,
  ResolvedCompany,
  XbrlFinancialReport
} from "./types.js";

const SEC_USER_AGENT = "EuroStudySecEdgarMcp/1.0 (luj704209@gmail.com)";
const MIN_REQUEST_INTERVAL_MS = 140;

let lastRequestAt = 0;
let tickersCache: { fetchedAt: number; items: ResolvedCompany[] } | null = null;

async function throttledFetch(url: string): Promise<Response> {
  const now = Date.now();
  const wait = MIN_REQUEST_INTERVAL_MS - (now - lastRequestAt);
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastRequestAt = Date.now();

  const res = await fetch(url, {
    headers: {
      "User-Agent": SEC_USER_AGENT,
      Accept: "application/json, application/xml, text/xml, */*"
    },
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`SEC EDGAR HTTP ${res.status} on ${url}: ${body.slice(0, 200)}`);
  }
  return res;
}

export function padCik(cikOrNum: string | number): string {
  const digits = String(cikOrNum).replace(/\D/g, "");
  if (!digits) {
    throw new Error(`Invalid CIK: ${String(cikOrNum)}`);
  }
  return digits.padStart(10, "0");
}

export function roundTo(n: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

export async function loadTickerDirectory(): Promise<ResolvedCompany[]> {
  if (tickersCache && Date.now() - tickersCache.fetchedAt < 12 * 3600 * 1000) {
    return tickersCache.items;
  }
  const res = await throttledFetch("https://www.sec.gov/files/company_tickers.json");
  const raw = (await res.json()) as Record<string, { cik_str: number; ticker: string; title: string }>;
  const items: ResolvedCompany[] = Object.values(raw).map((r) => ({
    cik10: padCik(r.cik_str),
    cikNumber: Number(r.cik_str),
    ticker: r.ticker ? r.ticker.toUpperCase() : null,
    title: r.title
  }));
  tickersCache = { fetchedAt: Date.now(), items };
  return items;
}

export async function resolveCompany(query: string): Promise<ResolvedCompany> {
  const q = query.trim();
  if (!q) {
    throw new Error("Empty company ticker, CIK, or name.");
  }
  const dir = await loadTickerDirectory();

  // Direct numeric CIK lookup
  if (/^\d{1,10}$/.test(q)) {
    const cik10 = padCik(q);
    const hit = dir.find((x) => x.cik10 === cik10);
    if (hit) return hit;
    return { cik10, cikNumber: parseInt(cik10, 10), ticker: null, title: `CIK ${cik10}` };
  }

  const upper = q.toUpperCase().replace(/\./g, "-");
  const exactTicker = dir.find((x) => x.ticker === upper || x.ticker === q.toUpperCase());
  if (exactTicker) return exactTicker;

  const low = q.toLowerCase();
  const prefixTitle = dir.find((x) => x.title.toLowerCase().startsWith(low));
  if (prefixTitle) return prefixTitle;

  const subTitle = dir.find((x) => x.title.toLowerCase().includes(low));
  if (subTitle) return subTitle;

  throw new Error(`No SEC company found matching '${query}'. Try a US stock ticker (e.g. AAPL, NVDA) or 10-digit CIK.`);
}

export function buildArchiveDocUrl(cik10: string, accessionNumber: string, primaryDocument: string): string {
  const cikNum = parseInt(cik10, 10);
  const accnNoDashes = accessionNumber.replace(/-/g, "");
  const cleanDoc = primaryDocument.replace(/^xsl[^/]+\//i, "");
  return `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accnNoDashes}/${cleanDoc}`;
}

export async function fetchCompanySubmissions(
  companyQuery: string,
  formFilter?: string[],
  limit = 20
): Promise<CompanySubmissionsSummary> {
  const resolved = await resolveCompany(companyQuery);
  const res = await throttledFetch(`https://data.sec.gov/submissions/CIK${resolved.cik10}.json`);
  const data = (await res.json()) as Record<string, any>;

  const recent = data?.filings?.recent ?? {};
  const forms: string[] = recent.form ?? [];
  const filingDates: string[] = recent.filingDate ?? [];
  const reportDates: string[] = recent.reportDate ?? [];
  const accns: string[] = recent.accessionNumber ?? [];
  const docs: string[] = recent.primaryDocument ?? [];
  const descs: string[] = recent.primaryDocDescription ?? [];
  const isXbrls: number[] = recent.isXBRL ?? [];

  const filterSet = formFilter?.length ? new Set(formFilter.map((f) => f.trim().toUpperCase())) : null;
  const filings: FilingRecord[] = [];

  for (let i = 0; i < forms.length && filings.length < limit; i++) {
    const form = String(forms[i] || "");
    if (filterSet && !filterSet.has(form.toUpperCase())) {
      continue;
    }
    const accn = String(accns[i] || "");
    const pdoc = String(docs[i] || "");
    filings.push({
      form,
      filingDate: String(filingDates[i] || ""),
      reportDate: reportDates[i] ? String(reportDates[i]) : null,
      accessionNumber: accn,
      primaryDocument: pdoc,
      description: descs[i] ? String(descs[i]) : null,
      isXBRL: Boolean(isXbrls[i]),
      documentUrl: buildArchiveDocUrl(resolved.cik10, accn, pdoc)
    });
  }

  return {
    cik10: resolved.cik10,
    name: String(data.name || resolved.title),
    tickers: Array.isArray(data.tickers) ? data.tickers : resolved.ticker ? [resolved.ticker] : [],
    exchanges: Array.isArray(data.exchanges) ? data.exchanges : [],
    sic: data.sic ? String(data.sic) : null,
    sicDescription: data.sicDescription ? String(data.sicDescription) : null,
    fiscalYearEnd: data.fiscalYearEnd ? String(data.fiscalYearEnd) : null,
    stateOfIncorporation: data.stateOfIncorporation ? String(data.stateOfIncorporation) : null,
    website: data.website ? String(data.website) : null,
    recentFilings: filings
  };
}

interface XbrlPoint {
  start?: string;
  end: string;
  val: number;
  accn: string;
  fy?: number;
  fp?: string;
  form: string;
  filed: string;
}

const METRIC_TAG_CANDIDATES: Record<string, { tags: string[]; isDuration: boolean; unitPrefer: string[] }> = {
  revenue: {
    tags: [
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
      "Revenues",
      "SalesRevenueNet",
      "RevenuesNetOfInterestExpense",
      "InterestAndDividendIncomeOperating"
    ],
    isDuration: true,
    unitPrefer: ["USD"]
  },
  operatingIncome: {
    tags: ["OperatingIncomeLoss", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest"],
    isDuration: true,
    unitPrefer: ["USD"]
  },
  netIncome: {
    tags: ["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"],
    isDuration: true,
    unitPrefer: ["USD"]
  },
  epsDiluted: {
    tags: ["EarningsPerShareDiluted", "EarningsPerShareBasic"],
    isDuration: true,
    unitPrefer: ["USD/shares"]
  },
  operatingCashFlow: {
    tags: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
    isDuration: true,
    unitPrefer: ["USD"]
  },
  cashAndEquivalents: {
    tags: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
    isDuration: false,
    unitPrefer: ["USD"]
  },
  totalAssets: {
    tags: ["Assets"],
    isDuration: false,
    unitPrefer: ["USD"]
  },
  totalLiabilities: {
    tags: ["Liabilities"],
    isDuration: false,
    unitPrefer: ["USD"]
  },
  stockholdersEquity: {
    tags: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    isDuration: false,
    unitPrefer: ["USD"]
  }
};

function daySpan(startIso?: string, endIso?: string): number | null {
  if (!startIso || !endIso) return null;
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (Number.isNaN(s) || Number.isNaN(e)) return null;
  return Math.round((e - s) / (24 * 3600 * 1000));
}

function selectBestTag(
  usGaap: Record<string, any>,
  candidates: string[],
  unitPrefer: string[],
  allowedForms: Set<string>,
  isDuration: boolean,
  durationMode: "annual" | "quarterly" | "ytd9m"
): { tag: string | null; points: XbrlPoint[] } {
  let bestTag: string | null = null;
  let bestLatestFiled = "";
  let bestPoints: XbrlPoint[] = [];

  for (const tag of candidates) {
    const entry = usGaap[tag];
    if (!entry?.units) continue;
    const unitKey = unitPrefer.find((u) => entry.units[u]) ?? Object.keys(entry.units)[0];
    if (!unitKey) continue;
    const rawPts = (entry.units[unitKey] ?? []) as XbrlPoint[];
    const filtered = rawPts.filter((p) => {
      if (!allowedForms.has(String(p.form || "").toUpperCase())) return false;
      if (typeof p.val !== "number" || !p.end) return false;
      if (isDuration) {
        const days = daySpan(p.start, p.end);
        if (days === null) return false;
        if (durationMode === "annual" && days < 300) return false;
        if (durationMode === "quarterly" && (days < 60 || days > 125)) return false;
        if (durationMode === "ytd9m" && (days < 230 || days > 295)) return false;
      }
      return true;
    });
    if (!filtered.length) continue;
    const maxFiled = filtered.reduce((acc, p) => (p.filed > acc ? p.filed : acc), "");
    // Prefer the tag with the most recent filing date (handles ASC 606 tag migrations cleanly)
    if (maxFiled > bestLatestFiled) {
      bestLatestFiled = maxFiled;
      bestTag = tag;
      bestPoints = filtered;
    }
  }

  return { tag: bestTag, points: bestPoints };
}

function collectSeriesMap(
  usGaap: Record<string, any>,
  allowedForms: Set<string>,
  durationMode: "annual" | "quarterly" | "ytd9m"
): {
  tagsResolved: Record<string, string | null>;
  periodMap: Map<string, FinancialPeriodRow & { _metaFiled?: string }>;
} {
  const tagsResolved: Record<string, string | null> = {};
  const periodMap = new Map<string, FinancialPeriodRow & { _metaFiled?: string }>();

  for (const [metricKey, cfg] of Object.entries(METRIC_TAG_CANDIDATES)) {
    const { tag, points } = selectBestTag(
      usGaap,
      cfg.tags,
      cfg.unitPrefer,
      allowedForms,
      cfg.isDuration,
      durationMode
    );
    tagsResolved[metricKey] = tag;

    // Group points by period endDate:
    // - Value comes from the latest filing (captures amendments/restatements)
    // - Fiscal metadata (fy, fp, form, filed) comes from the EARLIEST original filing
    //   so comparative balance-sheet/cashflow points in later 10-Qs never overwrite Q2 -> Q3.
    const byEnd = new Map<string, { valPt: XbrlPoint; metaPt: XbrlPoint }>();
    for (const pt of points) {
      const prev = byEnd.get(pt.end);
      if (!prev) {
        byEnd.set(pt.end, { valPt: pt, metaPt: pt });
      } else {
        if (pt.filed > prev.valPt.filed) prev.valPt = pt;
        if (pt.filed < prev.metaPt.filed) prev.metaPt = pt;
      }
    }

    for (const [endDate, { valPt, metaPt }] of byEnd.entries()) {
      let row = periodMap.get(endDate);
      if (!row) {
        row = {
          fiscalYear: metaPt.fy ?? null,
          fiscalPeriod: metaPt.fp ?? null,
          form: metaPt.form,
          filed: metaPt.filed,
          periodEnd: endDate,
          revenue: null,
          operatingIncome: null,
          netIncome: null,
          epsDiluted: null,
          operatingCashFlow: null,
          cashAndEquivalents: null,
          totalAssets: null,
          totalLiabilities: null,
          stockholdersEquity: null,
          operatingMarginPct: null,
          netMarginPct: null,
          roePct: null,
          debtToAssetsRatio: null,
          _metaFiled: metaPt.filed
        };
        periodMap.set(endDate, row);
      } else if (metaPt.filed < (row._metaFiled ?? "9999-99-99")) {
        row._metaFiled = metaPt.filed;
        row.filed = metaPt.filed;
        row.form = metaPt.form;
        if (metaPt.fy) row.fiscalYear = metaPt.fy;
        if (metaPt.fp) row.fiscalPeriod = metaPt.fp;
      }
      (row as unknown as Record<string, unknown>)[metricKey] = valPt.val;
    }
  }

  return { tagsResolved, periodMap };
}

export function extractXbrlFinancialReport(
  factsData: Record<string, any>,
  cik10: string,
  ticker: string | null,
  periodType: "annual" | "quarterly" = "annual",
  limit = 6
): XbrlFinancialReport {
  const usGaap: Record<string, any> = factsData?.facts?.["us-gaap"] ?? {};
  const annualForms = new Set(["10-K", "10-K/A", "20-F", "20-F/A"]);
  const quarterlyForms = new Set(["10-Q", "10-Q/A"]);

  let tagsResolved: Record<string, string | null>;
  let rowsPool: Array<FinancialPeriodRow & { _metaFiled?: string }>;

  if (periodType === "annual") {
    const collected = collectSeriesMap(usGaap, annualForms, "annual");
    tagsResolved = collected.tagsResolved;
    rowsPool = Array.from(collected.periodMap.values());
  } else {
    const qCollected = collectSeriesMap(usGaap, quarterlyForms, "quarterly");
    tagsResolved = qCollected.tagsResolved;
    rowsPool = Array.from(qCollected.periodMap.values()).filter(
      (r) => r.revenue !== null || r.netIncome !== null
    );

    // Derive missing fiscal Q4 standalone numbers from (10-K annual - 9M 10-Q YTD)
    const annCollected = collectSeriesMap(usGaap, annualForms, "annual");
    const ytd9mCollected = collectSeriesMap(usGaap, quarterlyForms, "ytd9m");
    const ytdList = Array.from(ytd9mCollected.periodMap.values()).filter(
      (r) => r.revenue !== null || r.netIncome !== null
    );

    const existingEnds = new Set(rowsPool.map((r) => r.periodEnd));
    for (const ann of annCollected.periodMap.values()) {
      if (ann.revenue === null && ann.netIncome === null) continue;
      if (existingEnds.has(ann.periodEnd)) continue;

      const matchingYtd = ytdList.find((y) => {
        const gap = daySpan(y.periodEnd, ann.periodEnd);
        return gap !== null && gap >= 75 && gap <= 110;
      });
      if (!matchingYtd) continue;

      const diffNum = (a: number | null, b: number | null) => (a !== null && b !== null ? roundTo(a - b, 2) : null);
      rowsPool.push({
        fiscalYear: ann.fiscalYear,
        fiscalPeriod: "Q4",
        form: `${ann.form} (Q4 derived)`,
        filed: ann.filed,
        periodEnd: ann.periodEnd,
        revenue: diffNum(ann.revenue, matchingYtd.revenue),
        operatingIncome: diffNum(ann.operatingIncome, matchingYtd.operatingIncome),
        netIncome: diffNum(ann.netIncome, matchingYtd.netIncome),
        epsDiluted: null,
        operatingCashFlow: diffNum(ann.operatingCashFlow, matchingYtd.operatingCashFlow),
        cashAndEquivalents: ann.cashAndEquivalents,
        totalAssets: ann.totalAssets,
        totalLiabilities: ann.totalLiabilities,
        stockholdersEquity: ann.stockholdersEquity,
        operatingMarginPct: null,
        netMarginPct: null,
        roePct: null,
        debtToAssetsRatio: null
      });
    }
  }

  const sorted = rowsPool
    .filter((r) => r.revenue !== null || r.netIncome !== null)
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))
    .slice(0, limit)
    .map(({ _metaFiled: _drop, ...clean }) => clean);

  for (const row of sorted) {
    if (row.revenue && row.revenue !== 0) {
      if (row.operatingIncome !== null) {
        row.operatingMarginPct = roundTo((row.operatingIncome / row.revenue) * 100, 2);
      }
      if (row.netIncome !== null) {
        row.netMarginPct = roundTo((row.netIncome / row.revenue) * 100, 2);
      }
    }
    if (row.netIncome !== null && row.stockholdersEquity && row.stockholdersEquity > 0) {
      row.roePct = roundTo((row.netIncome / row.stockholdersEquity) * 100, 2);
    }
    if (row.totalLiabilities !== null && row.totalAssets && row.totalAssets > 0) {
      row.debtToAssetsRatio = roundTo(row.totalLiabilities / row.totalAssets, 3);
    }
  }

  return {
    cik10,
    entityName: String(factsData?.entityName || ticker || cik10),
    ticker,
    periodType,
    tagsResolved,
    periods: sorted
  };
}

export async function fetchXbrlFinancials(
  companyQuery: string,
  periodType: "annual" | "quarterly" = "annual",
  limit = 6
): Promise<XbrlFinancialReport> {
  const resolved = await resolveCompany(companyQuery);
  const res = await throttledFetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${resolved.cik10}.json`);
  const factsData = (await res.json()) as Record<string, any>;
  return extractXbrlFinancialReport(factsData, resolved.cik10, resolved.ticker, periodType, limit);
}

const TX_CODE_MEANINGS: Record<string, string> = {
  P: "Open-market or private purchase",
  S: "Open-market or private sale",
  A: "Grant, award, or other acquisition",
  D: "Disposition to issuer",
  F: "Payment of exercise price or tax liability via shares",
  M: "Exercise or conversion of derivative security",
  G: "Bona fide gift",
  C: "Conversion of derivative security",
  J: "Other acquisition or disposition"
};

function extractXmlTag(block: string, tagName: string): string | null {
  const m = block.match(new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, "i"));
  if (!m) return null;
  const inner = m[1];
  const valMatch = inner.match(/<value>([\s\S]*?)<\/value>/i);
  const raw = (valMatch ? valMatch[1] : inner).replace(/<[^>]+>/g, "").trim();
  return raw || null;
}

function parseBoolTag(block: string, tagName: string): boolean {
  const val = extractXmlTag(block, tagName);
  return val === "1" || val?.toLowerCase() === "true";
}

export function parseForm4Xml(
  xml: string,
  meta: { filingDate: string; accessionNumber: string; documentUrl: string }
): Form4TransactionRow[] {
  const ownerName = extractXmlTag(xml, "rptOwnerName") ?? "Unknown Reporting Owner";
  const officerTitle = extractXmlTag(xml, "officerTitle");
  const isDirector = parseBoolTag(xml, "isDirector");
  const isOfficer = parseBoolTag(xml, "isOfficer");
  const isTenPercentOwner = parseBoolTag(xml, "isTenPercentOwner");
  const aff10b5OneRaw = extractXmlTag(xml, "aff10b5One");
  const isRule10b51 =
    aff10b5OneRaw === null ? null : aff10b5OneRaw === "1" || aff10b5OneRaw.toLowerCase() === "true";

  const txBlocks = xml.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/gi) ?? [];
  const rows: Form4TransactionRow[] = [];

  for (const blk of txBlocks) {
    const securityTitle = extractXmlTag(blk, "securityTitle") ?? "Common Stock";
    const transactionDate = extractXmlTag(blk, "transactionDate");
    const transactionCode = (extractXmlTag(blk, "transactionCode") ?? "?").toUpperCase();
    const acqDisp = (extractXmlTag(blk, "transactionAcquiredDisposedCode") ?? "").toUpperCase();

    const sharesStr = extractXmlTag(blk, "transactionShares");
    const priceStr = extractXmlTag(blk, "transactionPricePerShare");
    const postSharesStr = extractXmlTag(blk, "sharesOwnedFollowingTransaction");

    const shares = sharesStr !== null && Number.isFinite(Number(sharesStr)) ? Number(sharesStr) : null;
    const pricePerShare = priceStr !== null && Number.isFinite(Number(priceStr)) ? Number(priceStr) : null;
    const totalValueUsd =
      shares !== null && pricePerShare !== null ? roundTo(shares * pricePerShare, 2) : null;
    const sharesOwnedAfter =
      postSharesStr !== null && Number.isFinite(Number(postSharesStr)) ? Number(postSharesStr) : null;

    rows.push({
      filingDate: meta.filingDate,
      accessionNumber: meta.accessionNumber,
      documentUrl: meta.documentUrl,
      reportingOwner: ownerName,
      officerTitle,
      isDirector,
      isOfficer,
      isTenPercentOwner,
      isRule10b51,
      securityTitle,
      transactionDate,
      transactionCode,
      transactionMeaning: TX_CODE_MEANINGS[transactionCode] ?? `Code ${transactionCode}`,
      acquiredOrDisposed: acqDisp,
      shares,
      pricePerShare,
      totalValueUsd,
      sharesOwnedAfter
    });
  }
  return rows;
}

export async function fetchInsiderForm4Report(
  companyQuery: string,
  maxFilings = 8
): Promise<Form4SummaryReport> {
  const subs = await fetchCompanySubmissions(companyQuery, ["4"], maxFilings);
  const allRows: Form4TransactionRow[] = [];
  let filingsParsed = 0;

  for (const f of subs.recentFilings) {
    if (!f.primaryDocument.toLowerCase().endsWith(".xml")) continue;
    try {
      const res = await throttledFetch(f.documentUrl);
      const xml = await res.text();
      const parsed = parseForm4Xml(xml, {
        filingDate: f.filingDate,
        accessionNumber: f.accessionNumber,
        documentUrl: f.documentUrl
      });
      allRows.push(...parsed);
      filingsParsed += 1;
    } catch {
      // Skip malformed legacy XML
    }
  }

  let purchaseUsd = 0;
  let saleUsd = 0;
  for (const r of allRows) {
    if (r.totalValueUsd === null) continue;
    if (r.transactionCode === "P") purchaseUsd += r.totalValueUsd;
    if (r.transactionCode === "S") saleUsd += r.totalValueUsd;
  }

  return {
    cik10: subs.cik10,
    entityName: subs.name,
    ticker: subs.tickers[0] ?? null,
    filingsParsed,
    openMarketPurchaseUsd: roundTo(purchaseUsd, 2),
    openMarketSaleUsd: roundTo(saleUsd, 2),
    netInsiderFlowUsd: roundTo(purchaseUsd - saleUsd, 2),
    transactions: allRows
  };
}

export async function searchSecEftsFilings(opts: {
  query?: string;
  forms?: string[];
  startDate?: string;
  endDate?: string;
  limit?: number;
}): Promise<{ totalHits: number; hits: EftsSearchHit[] }> {
  const params = new URLSearchParams();
  if (opts.query?.trim()) {
    params.set("q", opts.query.trim());
  }
  if (opts.forms?.length) {
    params.set("forms", opts.forms.map((f) => f.trim().toUpperCase()).join(","));
  }
  if (opts.startDate || opts.endDate) {
    params.set("dateRange", "custom");
    if (opts.startDate) params.set("startdt", opts.startDate);
    if (opts.endDate) params.set("enddt", opts.endDate);
  }

  const res = await throttledFetch(`https://efts.sec.gov/LATEST/search-index?${params.toString()}`);
  const data = (await res.json()) as Record<string, any>;
  const totalHits = Number(data?.hits?.total?.value ?? 0);
  const rawHits = (data?.hits?.hits ?? []) as Array<Record<string, any>>;
  const limit = Math.min(opts.limit ?? 20, 50);

  const hits: EftsSearchHit[] = rawHits.slice(0, limit).map((h) => {
    const src = h._source ?? {};
    const ciks: string[] = Array.isArray(src.ciks) ? src.ciks : [];
    const adsh = String(src.adsh || h._id || "").split(":")[0];
    const cikNum = ciks.length ? parseInt(ciks[0], 10) : 0;
    const accnNoDashes = adsh.replace(/-/g, "");
    return {
      adsh,
      form: String(src.form || ""),
      rootForms: Array.isArray(src.root_forms) ? src.root_forms : [],
      fileDate: String(src.file_date || ""),
      periodEnding: src.period_ending ? String(src.period_ending) : null,
      entityNames: Array.isArray(src.display_names) ? src.display_names : [],
      ciks,
      bizLocations: Array.isArray(src.biz_locations) ? src.biz_locations : [],
      bizStates: Array.isArray(src.biz_states) ? src.biz_states : [],
      edgarIndexUrl:
        cikNum && accnNoDashes
          ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accnNoDashes}/${adsh}-index.htm`
          : "https://www.sec.gov/edgar/searchedgar/companysearch"
    };
  });

  return { totalHits, hits };
}
