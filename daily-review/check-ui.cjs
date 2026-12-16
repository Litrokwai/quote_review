const { chromium } = require('C:/Users/wangjl/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
    args: ['--no-first-run', '--disable-gpu'],
  });
  const issues = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', (error) => issues.push(error.message));
  await page.goto(pathToFileURL(resolve('daily-market-review.html')).href);
  await page.waitForSelector('#detail-rows tr');
  assert.equal(await page.locator('#review-date').inputValue(), '2026-12-08');
  assert.match(await page.locator('#session-status').innerText(), /待/);
  const defaultMetrics = await page.locator('#up-sealed, #down-sealed, #up-failed, #down-failed').allTextContents();
  assert.equal(Number(defaultMetrics[0]) + Number(defaultMetrics[2]), 120);
  assert.equal(Number(defaultMetrics[1]) + Number(defaultMetrics[3]), 29);
  assert.equal(await page.locator('.trend-day').count(), 12);
  assert.equal(await page.locator('#detail-rows tr').count(), 12);
  const marketFields = async () => {
    const first = page.locator('#detail-rows tr').first();
    const cells = await first.locator('td').allTextContents();
    assert.equal(cells.length, 14);
    const code = await first.locator('.security-code').innerText();
    const rendered = await page.evaluate((symbol) => {
      return JSON.parse(document.getElementById('embedded-data').textContent).events
        .find((event) => event.symbol === symbol && event.date === '2026-12-08' && event.direction === 'up');
    }, code);
    assert.equal(cells[1], rendered.industry);
    assert.equal(Number(cells[5].replaceAll(',', '')), rendered.close);
    assert.match(cells[6], /股$/);
    assert.match(cells[7], /元$/);
    assert.equal(Number((await first.locator('td').nth(6).getAttribute('title')).replace(/[,\s股]/g, '')), rendered.volume);
    assert.equal(Number((await first.locator('td').nth(7).getAttribute('title')).replace(/[,\s元]/g, '')), rendered.amount);
    assert.equal(cells[2], '自然板');
    assert.match(cells[4], /^\d{2}:\d{2}:\d{2}$/);
    assert.equal(cells[4], rendered.firstSealTime);
    assert.match(cells[8], /元$/);
    const cap = (await first.locator("td").nth(8).getAttribute("title")).replace(/[,\s元]/g, "");
    assert.ok(Math.abs(Number(cap) - rendered.marketCap) < 0.011);
    return cells.slice(1, 9);
  };
  const originalMarketFields = await marketFields();
  assert.match(await page.locator('#coverage-note').innerText(), /自然板含 56 条/);
  assert.equal(await page.locator('#pattern-rows button').count(), 4);
  assert.equal(await page.locator('#pattern-filter option[value="unknown"]').count(), 0);
  await page.screenshot({ path: 'quote_review/daily-review/desktop.png' });

  await page.selectOption('#review-date', '2026-12-04');
  assert.equal((await page.locator('#up-sealed').innerText()).trim(), '32');
  assert.equal((await page.locator('#up-failed').innerText()).trim(), '25');
  assert.match(await page.locator('#detail-note').innerText(), /57/);
  assert.match(await page.locator('#session-status').innerText(), /12.07/);
  await page.click('#direction-down');
  assert.equal(await page.locator('#direction-down').getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('#detail-note').innerText(), /76/);
  await page.locator('#pattern-rows button').filter({ hasText: '炸板' }).click();
  assert.equal(await page.locator('#pattern-filter').inputValue(), 'failed');
  assert.match(await page.locator('#detail-note').innerText(), /14/);
  await page.click('#page-next');
  assert.equal(await page.locator('#detail-rows tr').count(), 2);
  await page.locator('#stock-filter').fill('000000');
  assert.match(await page.locator('#detail-rows').innerText(), /没有|暂无|无匹配/);
  await page.locator('#stock-filter').clear();
  await page.click('#next-date');
  assert.equal(await page.locator('#review-date').inputValue(), '2026-12-07');

  const actualCsv = resolve('daily-review-refresh/daily_review_events.csv');
  await page.locator('#load-csv').setInputFiles(actualCsv);
  await page.waitForFunction(() => /导入/.test(document.querySelector('#import-status').textContent));
  assert.match(await page.locator('#import-status').innerText(), /1,905|1905/);
  await page.reload();
  await page.waitForSelector('.trend-day');
  assert.equal(await page.locator('#review-date option[value="2026-12-08"]').count(), 1);
  assert.deepEqual(await marketFields(), originalMarketFields);

  const mobile = await browser.newPage({ viewport: { width: 390, height: 860 } });
  mobile.on('pageerror', (error) => issues.push(error.message));
  await mobile.goto(pathToFileURL(resolve('daily-market-review.html')).href);
  await mobile.waitForSelector('#detail-rows tr');
  const pageOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(pageOverflow, 0);
  await mobile.screenshot({ path: 'quote_review/daily-review/mobile.png' });
  assert.deepEqual(issues, []);
  console.log(JSON.stringify({ defaultMetrics, originalMarketFields, pageOverflow, errors: issues }));
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
