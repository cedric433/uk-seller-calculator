const { test, expect } = require("@playwright/test");

const BLOCKED_SOURCE_PATTERN = /please verify yourself|captcha|robot check|cloudflare|just a moment|security check|access denied|checking your browser/i;
const EDGE_HEADERS = ["cf-ray", "x-amz-cf-id", "x-cache", "x-served-by", "via"];

function finalUrl(page, requestedUrl) {
  const currentUrl = page.url();
  const url = currentUrl && currentUrl !== "about:blank" ? currentUrl : requestedUrl;
  return url ? url.split(/[?#]/, 1)[0] : "unavailable";
}

function blockedSource(page, platform, response, reason, requestedUrl) {
  const headers = response ? response.headers() : {};
  const edgeHeaderName = EDGE_HEADERS.find((name) => headers[name]);
  const diagnostics = {
    platform,
    reason,
    finalUrl: finalUrl(page, requestedUrl),
    status: response ? response.status() : "unavailable",
    ...(edgeHeaderName ? { edgeHeader: `${edgeHeaderName}: ${headers[edgeHeaderName].slice(0, 160)}` } : {})
  };
  const message = Object.entries(diagnostics).map(([key, value]) => `${key}=${value}`).join("; ");
  const escapeAnnotation = (value) => String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A")
    .replace(/:/g, "%3A")
    .replace(/,/g, "%2C");

  console.log(`[fee-monitor] ${message}`);
  console.log(`::warning title=Fee source inconclusive (${escapeAnnotation(platform)})::${escapeAnnotation(message)}`);
  return null;
}

async function readSource(page, platform, url) {
  let response;
  try {
    response = await page.goto(url);
  } catch {
    return blockedSource(page, platform, null, "navigation failed", url);
  }
  if (!response || !response.ok()) {
    return blockedSource(page, platform, response, "source returned an unsuccessful response");
  }

  const text = await page.locator("body").innerText();

  if (!text.trim()) {
    return blockedSource(page, platform, response, "source returned an empty body");
  }
  if (BLOCKED_SOURCE_PATTERN.test(text)) {
    return blockedSource(page, platform, response, "verification or anti-bot page detected");
  }
  return text;
}

function expectSourceRates(text, platform, url, expectedRates) {
  for (const rate of expectedRates) {
    expect(text, `${platform} source ${url} no longer contains "${rate}". Review the current fee schedule and update fees.js and this monitor if the model changed.`).toContain(rate);
  }
}

test("eBay UK business fees have not changed", async ({ page }) => {
  const url = "https://www.ebay.co.uk/help/selling/selling-fees/Fees-business-sellers?id=4809";
  const text = await readSource(page, "eBay UK business", url);
  if (!text) return;
  expectSourceRates(text, "eBay UK business", url, ["11.9%", "0.35%"]);
});

test("Etsy transaction, regulatory, and advertising fees have not changed", async ({ page }) => {
  const url = "https://help.etsy.com/hc/en-gb/articles/115014483627-What-are-the-Fees-and-Taxes-for-Selling-on-Etsy-?segment=selling";
  const text = await readSource(page, "Etsy UK", url);
  if (!text) return;
  expectSourceRates(text, "Etsy UK", url, ["6.5%", "15%"]);
});

test("Etsy UK regulatory fee has not changed", async ({ page }) => {
  const url = "https://help.etsy.com/hc/en-gb/articles/1500011073202-Regulatory-Operating-FEE";
  const text = await readSource(page, "Etsy UK regulatory fee", url);
  if (!text) return;
  expectSourceRates(text, "Etsy UK regulatory fee", url, ["United Kingdom", "0.48%"]);
});

test("Etsy UK payment processing rate has not changed", async ({ page }) => {
  const url = "https://help.etsy.com/hc/en-gb/articles/115015628847-What-are-Payment-Processing-Fees-for-Selling-on-Etsy";
  const text = await readSource(page, "Etsy UK payment processing", url);
  if (!text) return;
  expect(text, `Etsy source ${url} no longer lists the UK processing fee as 4% + £0.20. Review the current fee schedule and update fees.js and this monitor if the model changed.`).toMatch(/United Kingdom\s*4%\s*\+\s*£?0\.20 GBP/);
});

test("Vinted price list identifies buyer transaction fees and optional seller services", async ({ page }) => {
  const url = "https://www.vinted.co.uk/pricelist";
  const text = await readSource(page, "Vinted UK", url);
  if (!text) return;
  expect(text, `Vinted source ${url} no longer describes the buyer-paid transaction fee. Review the current fee schedule and update fees.js and this monitor if the model changed.`).toContain("mandatory platform fee paid at checkout");
  expect(text, `Vinted source ${url} no longer describes seller services as optional. Review the current fee schedule and update fees.js and this monitor if the model changed.`).toContain("Sellers can improve the visibility of items by opting for the following services");
});

test("blocked, verification, and empty sources are inconclusive", async ({ page }) => {
  const samples = [
    { path: "/fee-monitor-blocked", status: 403, body: "Access denied" },
    { path: "/fee-monitor-verification", status: 200, body: "Please verify yourself before continuing" },
    { path: "/fee-monitor-empty", status: 200, body: "" }
  ];

  for (const sample of samples) {
    const url = `https://www.vinted.co.uk${sample.path}`;
    await page.route(url, (route) => route.fulfill({
      status: sample.status,
      contentType: "text/html",
      headers: sample.status === 403 ? { "cf-ray": "test-edge-id" } : {},
      body: sample.body
    }));
    expect(await readSource(page, "Vinted UK test", url)).toBeNull();
    await page.unroute(url);
  }
});
