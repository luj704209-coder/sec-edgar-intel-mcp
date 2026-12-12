export interface ResolvedCompany {
  cik10: string;
  cikNumber: number;
  ticker: string | null;
  title: string;
}

export interface FilingRecord {
  form: string;
  filingDate: string;
  reportDate: string | null;
  accessionNumber: string;
  primaryDocument: string;
  description: string | null;
  isXBRL: boolean;
  documentUrl: string;
}

export interface CompanySubmissionsSummary {
  cik10: string;
  name: string;
  tickers: string[];
  exchanges: string[];
  sic: string | null;
  sicDescription: string | null;
  fiscalYearEnd: string | null;
  stateOfIncorporation: string | null;
  website: string | null;
  recentFilings: FilingRecord[];
}

export interface FinancialPeriodRow {
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string;
  filed: string;
  periodEnd: string;
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  epsDiluted: number | null;
  operatingCashFlow: number | null;
  cashAndEquivalents: number | null;
  totalAssets: number | null;
  totalLiabilities: number | null;
  stockholdersEquity: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  roePct: number | null;
  debtToAssetsRatio: number | null;
}

export interface XbrlFinancialReport {
  cik10: string;
  entityName: string;
  ticker: string | null;
  periodType: "annual" | "quarterly";
  tagsResolved: Record<string, string | null>;
  periods: FinancialPeriodRow[];
}

export interface Form4TransactionRow {
  filingDate: string;
  accessionNumber: string;
  documentUrl: string;
  reportingOwner: string;
  officerTitle: string | null;
  isDirector: boolean;
  isOfficer: boolean;
  isTenPercentOwner: boolean;
  isRule10b51: boolean | null;
  securityTitle: string;
  transactionDate: string | null;
  transactionCode: string;
  transactionMeaning: string;
  acquiredOrDisposed: "A" | "D" | string;
  shares: number | null;
  pricePerShare: number | null;
  totalValueUsd: number | null;
  sharesOwnedAfter: number | null;
}

export interface Form4SummaryReport {
  cik10: string;
  entityName: string;
  ticker: string | null;
  filingsParsed: number;
  openMarketPurchaseUsd: number;
  openMarketSaleUsd: number;
  netInsiderFlowUsd: number;
  transactions: Form4TransactionRow[];
}

export interface EftsSearchHit {
  adsh: string;
  form: string;
  rootForms: string[];
  fileDate: string;
  periodEnding: string | null;
  entityNames: string[];
  ciks: string[];
  bizLocations: string[];
  bizStates: string[];
  edgarIndexUrl: string;
}
