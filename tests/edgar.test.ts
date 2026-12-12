import { describe, expect, it } from "vitest";
import { buildArchiveDocUrl, extractXbrlFinancialReport, padCik, parseForm4Xml } from "../src/edgarClient.js";

describe("SEC EDGAR MCP unit tests", () => {
  it("pads numeric CIKs and strips XSLT prefixes cleanly", () => {
    expect(padCik(320193)).toBe("0000320193");
    expect(padCik("0001045810")).toBe("0001045810");
    expect(buildArchiveDocUrl("0000320193", "0001140361-26-047716", "xslF345X06/form4.xml")).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000114036126047716/form4.xml"
    );
  });

  it("parses raw SEC Form 4 XML with Rule 10b5-1 flag and computed USD totals", () => {
    const sampleXml = `<?xml version="1.0"?>
<ownershipDocument>
  <reportingOwner>
    <reportingOwnerId><rptOwnerName>Newstead Jennifer</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship>
      <isDirector>false</isDirector>
      <isOfficer>true</isOfficer>
      <isTenPercentOwner>false</isTenPercentOwner>
      <officerTitle>SVP, GC</officerTitle>
    </reportingOwnerRelationship>
  </reportingOwner>
  <aff10b5One>true</aff10b5One>
  <nonDerivativeTable>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-12-08</value></transactionDate>
      <transactionCoding><transactionCode>S</transactionCode></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>2398</value></transactionShares>
        <transactionPricePerShare><value>350.37</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
      </transactionAmounts>
      <postTransactionAmounts>
        <sharesOwnedFollowingTransaction><value>18006</value></sharesOwnedFollowingTransaction>
      </postTransactionAmounts>
    </nonDerivativeTransaction>
  </nonDerivativeTable>
</ownershipDocument>`;

    const rows = parseForm4Xml(sampleXml, {
      filingDate: "2026-12-10",
      accessionNumber: "0001140361-26-047716",
      documentUrl: "https://www.sec.gov/Archives/edgar/data/320193/000114036126047716/form4.xml"
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].reportingOwner).toBe("Newstead Jennifer");
    expect(rows[0].isOfficer).toBe(true);
    expect(rows[0].isDirector).toBe(false);
    expect(rows[0].isRule10b51).toBe(true);
    expect(rows[0].transactionCode).toBe("S");
    expect(rows[0].shares).toBe(2398);
    expect(rows[0].pricePerShare).toBe(350.37);
    expect(rows[0].totalValueUsd).toBe(840187.26);
    expect(rows[0].sharesOwnedAfter).toBe(18006);
  });

  it("prefers newer ASC 606 revenue tags over stale 2018 Revenues and filters out YTD durations", () => {
    const mockFacts = {
      entityName: "Test Corp",
      facts: {
        "us-gaap": {
          Revenues: {
            units: {
              USD: [
                {
                  start: "2017-10-01",
                  end: "2018-09-29",
                  val: 1000,
                  accn: "a1",
                  fy: 2018,
                  fp: "FY",
                  form: "10-K",
                  filed: "2018-11-05"
                }
              ]
            }
          },
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: {
              USD: [
                {
                  start: "2025-10-01",
                  end: "2026-09-30",
                  val: 400000,
                  accn: "a2",
                  fy: 2026,
                  fp: "FY",
                  form: "10-K",
                  filed: "2026-11-03"
                },
                {
                  // 273-day YTD in a Q3 10-Q (ends June 30) should be ignored as a single quarter, but used for Q4 derivation
                  start: "2025-10-01",
                  end: "2026-06-30",
                  val: 300000,
                  accn: "a3",
                  fy: 2026,
                  fp: "Q3",
                  form: "10-Q",
                  filed: "2026-07-30"
                },
                {
                  start: "2026-04-01",
                  end: "2026-06-30",
                  val: 110000,
                  accn: "a3",
                  fy: 2026,
                  fp: "Q3",
                  form: "10-Q",
                  filed: "2026-07-30"
                }
              ]
            }
          },
          NetIncomeLoss: {
            units: {
              USD: [
                {
                  start: "2025-10-01",
                  end: "2026-09-30",
                  val: 100000,
                  accn: "a2",
                  fy: 2026,
                  fp: "FY",
                  form: "10-K",
                  filed: "2026-11-03"
                }
              ]
            }
          },
          StockholdersEquity: {
            units: {
              USD: [
                {
                  end: "2026-09-30",
                  val: 200000,
                  accn: "a2",
                  fy: 2026,
                  fp: "FY",
                  form: "10-K",
                  filed: "2026-11-03"
                }
              ]
            }
          }
        }
      }
    };

    const annual = extractXbrlFinancialReport(mockFacts, "0000000001", "TEST", "annual", 5);
    expect(annual.tagsResolved.revenue).toBe("RevenueFromContractWithCustomerExcludingAssessedTax");
    expect(annual.periods).toHaveLength(1);
    expect(annual.periods[0].revenue).toBe(400000);
    expect(annual.periods[0].netMarginPct).toBe(25);
    expect(annual.periods[0].roePct).toBe(50);

    const quarterly = extractXbrlFinancialReport(mockFacts, "0000000001", "TEST", "quarterly", 5);
    expect(quarterly.periods).toHaveLength(2);
    expect(quarterly.periods[0].fiscalPeriod).toBe("Q4");
    expect(quarterly.periods[0].revenue).toBe(100000);
    expect(quarterly.periods[1].revenue).toBe(110000);
    expect(quarterly.periods[1].fiscalPeriod).toBe("Q3");
  });

  it("prevents later comparative balance-sheet filings from overwriting prior quarter fp/fy", () => {
    const mockComparative = {
      entityName: "Nvidia Mock",
      facts: {
        "us-gaap": {
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: {
              USD: [
                { start: "2026-04-27", end: "2026-07-26", val: 30000, accn: "q2", fy: 2027, fp: "Q2", form: "10-Q", filed: "2026-08-26" },
                { start: "2026-07-27", end: "2026-10-25", val: 35000, accn: "q3", fy: 2027, fp: "Q3", form: "10-Q", filed: "2026-11-25" }
              ]
            }
          },
          Assets: {
            units: {
              USD: [
                { end: "2026-07-26", val: 90000, accn: "q3", fy: 2027, fp: "Q3", form: "10-Q", filed: "2026-11-25" },
                { end: "2026-10-25", val: 98000, accn: "q3", fy: 2027, fp: "Q3", form: "10-Q", filed: "2026-11-25" },
                // Orphan comparative Q4 balance sheet should NOT appear in quarterly income list
                { end: "2026-01-25", val: 80000, accn: "q1", fy: 2027, fp: "Q1", form: "10-Q", filed: "2026-05-25" }
              ]
            }
          }
        }
      }
    };
    const q = extractXbrlFinancialReport(mockComparative, "0001045810", "NVDA", "quarterly", 5);
    expect(q.periods).toHaveLength(2);
    expect(q.periods[0].periodEnd).toBe("2026-10-25");
    expect(q.periods[0].fiscalPeriod).toBe("Q3");
    expect(q.periods[1].periodEnd).toBe("2026-07-26");
    expect(q.periods[1].fiscalPeriod).toBe("Q2");
    expect(q.periods[1].totalAssets).toBe(90000);
  });
});
