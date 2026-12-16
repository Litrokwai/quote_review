const { chromium } = require('C:/Users/wangjl/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');

function summary(snapshot, day, size) {
  const end = snapshot.dates.indexOf(day);
  const start = snapshot.dates[end - size + 1];
  const events = snapshot.events.filter(event => event.date >= start && event.date <= day);
  const sealed = events.filter(event => event.sealed);
  const followup = sealed.filter(event => event.nextDate && event.nextDate <= day && typeof event.nextSealed === 'boolean');
  return {
    start, touches: events.length, stocks: new Set(events.map(event => event.symbol)).size,
    seals: sealed.length, observedNext: followup.length, nextSeals: followup.filter(event => event.nextSealed).length
  };
}
const integer = (text) => Number(text.trim().replaceAll(',', ''));
const percent = (hits, pool) => Number((hits / pool * 100).toFixed(1));

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true, args: ['--no-first-run', '--disable-gpu'],
  });
  try {
    const issues = [];
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => issues.push(error.message));
    const url = pathToFileURL(resolve('daily-market-review.html')).href;
    await page.goto(url);
    assert.equal(await page.locator('#daily-review-view').isVisible(), true);
    assert.equal(await page.locator('#factor-view').isVisible(), false);
    const snapshot = await page.locator('#limit-factor-data').evaluate(el => JSON.parse(el.textContent));
    assert.equal(snapshot.reviewDates.at(-1), '2026-12-09');
    assert.equal(await page.locator('#review-date').inputValue(), '2026-12-09');
    assert.match(await page.locator('#session-status').innerText(), /12.10.*待/);
    await page.getByRole('link', { name: '因子分析', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('factor-view').hidden === false);
    assert.equal(await page.locator('#daily-review-view').isVisible(), false);
    assert.equal(await page.locator('#daily-review-tools').isVisible(), false);
    assert.match(await page.title(), /涨停因子/);
    const latest = snapshot.reviewDates.at(-1);
    assert.equal(await page.locator('#factor-date').inputValue(), latest);
    assert.equal(await page.locator('[data-period="20"]').getAttribute('aria-pressed'), 'true');

    async function verify(day, size) {
      const expected = summary(snapshot, day, size);
      assert.equal(integer(await page.locator('#factor-stock-count').innerText()), expected.stocks);
      assert.equal(integer(await page.locator('#factor-touch-count').innerText()), expected.touches);
      assert.equal(parseFloat(await page.locator('#factor-seal-rate').innerText()), percent(expected.seals, expected.touches));
      assert.equal(parseFloat(await page.locator('#factor-next-rate').innerText()), percent(expected.nextSeals, expected.observedNext));
      assert.match(await page.locator('#factor-range').innerText(), new RegExp(expected.start));
      return expected;
    }

    const latestNumbers = await verify(latest, 20);
    assert.equal(await page.getByRole('tab', { name: '涨停因子' }).getAttribute('aria-selected'), 'true');
    const mapped = await page.locator('#limit-factor-concepts').evaluate(el => JSON.parse(el.textContent));
    assert.equal(mapped.source, '财联社概念板块');
    assert.ok((await page.locator('#factor-concept-note').innerText()).includes(latestNumbers.stocks + ' / ' + latestNumbers.stocks));
    assert.match(await page.locator('#factor-concept-source').innerText(), /触板当天/);
    const conceptButton = page.locator('#factor-concept-list button').first();
    const code = await conceptButton.getAttribute('data-concept');
    const matching = snapshot.events.filter(event => event.date >= latestNumbers.start && event.date <= latest &&
      mapped.membersByDate[event.date]?.[event.symbol]?.includes(code));
    const conceptStocks = new Set(matching.map(event => event.symbol)).size;
    const seals = matching.filter(event => event.sealed).length;
    await conceptButton.click();
    assert.equal(await page.locator('#factor-concept').inputValue(), code);
    const conceptNote = await page.locator('#factor-concept-note').innerText();
    const format = new Intl.NumberFormat('zh-CN');
    const expectedConceptNote = format.format(conceptStocks) + ' 只 · ' + format.format(matching.length) + ' 触板 · ' + format.format(seals) + ' 封板';
    assert.ok(conceptNote.includes(expectedConceptNote), conceptNote + ' expected: ' + expectedConceptNote);
    await page.locator('#factor-rows button').first().click();
    assert.match(await page.locator('#factor-rows').innerText(), /概念归属/);
    await page.selectOption('#factor-concept', '');
    await page.screenshot({ path: 'quote_review/daily-review/factor-desktop.png' });
    await page.locator('[data-period="5"]').click();
    await page.selectOption('#factor-date', '2026-12-04');
    const historicalNumbers = await verify('2026-12-04', 5);
    await page.locator('[data-sort="nextRed"]').click();
    assert.match(await page.locator('[data-sort="nextRed"]').locator('..').getAttribute('aria-sort'), /ascending|descending/);
    await page.locator('#factor-search').fill('000000');
    assert.match(await page.locator('#factor-rows').innerText(), /暂无|无匹配|没有|未找到/);
    await page.locator('#factor-search').clear();
    await page.locator('#factor-rows button').first().click();
    assert.match(await page.locator('#factor-rows').innerText(), /交易日|触板日|窗口内/);
    await page.getByRole('link', { name: '涨跌停复盘', exact: true }).click();
    assert.equal(await page.locator('#daily-review-view').isVisible(), true);
    assert.equal(await page.locator('#factor-view').isVisible(), false);
    assert.equal(await page.locator('#up-sealed').innerText(), '49');
    assert.equal(await page.locator('#down-sealed').innerText(), '8');
    await page.selectOption('#review-date', '2026-12-08');
    assert.match(await page.locator('#session-status').innerText(), /12.09.*已回填/);
    await page.getByRole('link', { name: '因子分析', exact: true }).click();
    await page.getByRole('tab', { name: '概念相关性' }).click();
    const conceptPanel = page.locator('#factor-concepts-panel');
    assert.equal(await conceptPanel.isVisible(), true);
    assert.equal(await page.locator('#factor-limit-panel').isVisible(), false);
    assert.match(await page.locator('#concept-relations-source').innerText(), /成分股|个股/);
    const dailyReturns = await page.locator('#concept-daily-returns').evaluate(el => JSON.parse(el.textContent));
    assert.equal(dailyReturns.dates.length, 100);
    assert.equal(dailyReturns.dates.at(-1), '2026-12-09');
    assert.ok(Math.abs(dailyReturns.concepts.CLS82517.returns.at(-2) - 3.9897622366) < 1e-8);
    await page.getByRole('tab', { name: '涨停主线' }).click();
    assert.equal(await page.locator('#factor-mainline-panel').isVisible(), true);
    assert.equal(await page.locator('#mainline-window').inputValue(), '10');
    assert.match(await page.locator('#mainline-range').innerText(), /2026-12-09/);
    assert.equal(await page.locator('#mainline-minimum').inputValue(), '3');
    const initialShares = await page.locator('#mainline-theme-rows .mainline-coverage-rate').allTextContents();
    assert.ok(initialShares.length > 1);
    assert.ok(initialShares.every((value, index) => index === 0 || parseFloat(value) <= parseFloat(initialShares[index - 1])));
    await page.selectOption('#mainline-minimum', '0');
    await page.locator('#mainline-theme-sort button[data-sort="stocks"]').click();
    assert.equal(await page.locator('#mainline-theme-sort button[data-sort="stocks"]').locator('..').getAttribute('aria-sort'), 'descending');
    await page.locator('#mainline-theme-search').fill('业绩超预期');
    const exactTheme = page.locator('#mainline-theme-rows tr').filter({ has: page.locator('button[data-theme="CLS80382"]') });
    assert.match(await exactTheme.innerText(), /239\s*\/\s*1,165/);
    assert.ok(Math.abs(parseFloat(await exactTheme.locator('.mainline-coverage-rate').innerText()) - 239 / 1165 * 100) < 0.06);
    await page.locator('#mainline-theme-search').fill('机器人概念');
    await page.locator('#mainline-theme-rows button[data-theme="CLS80201"]').click();
    assert.match(await page.locator('#mainline-members-note').innerText(), /机器人概念/);
    assert.match(await page.locator('#mainline-pair-note').innerText(), /[0-9]\.[0-9]/);
    const peerOptions = await page.locator('#mainline-peer option').all();
    assert.ok(peerOptions.length > 1);
    const secondPeer = await peerOptions[1].getAttribute('value');
    await page.selectOption('#mainline-peer', secondPeer);
    assert.match(await page.locator('#mainline-pair-note').innerText(), /[0-9]\.[0-9]/);
    await page.screenshot({ path: 'quote_review/daily-review/mainline-desktop.png' });
    await page.getByRole('tab', { name: '概念相关性' }).click();
    assert.match(await page.locator('#concept-relations-sample').innerText(), /20.*20/);
    assert.equal(await page.locator('#concept-relations-ranks tr').count(), 8);
    assert.ok((await page.locator('#concept-relations-performance').boundingBox()).width > 100);
    await page.selectOption('#concept-relations-window', '60');
    assert.match(await page.locator('#concept-relations-sample').innerText(), /60.*60/);
    await page.getByRole('tab', { name: '行业相关性' }).click();
    const industry = page.locator('#factor-industries-panel');
    assert.equal(await industry.isVisible(), true);
    assert.equal(await conceptPanel.isVisible(), false);
    const industryData = await page.locator('#industry-daily-returns').evaluate(el => JSON.parse(el.textContent));
    assert.equal(Object.keys(industryData.concepts).length, 31);
    assert.equal(industryData.dates.length, 100);
    assert.equal(industryData.dates.at(-1), '2026-12-09');
    assert.match(await page.locator('#industry-relations-source').innerText(), /申万/);
    assert.match(await page.locator('#industry-relations-sample').innerText(), /20.*20/);
    assert.equal(await page.locator('#industry-relations-ranks tr').count(), 8);
    assert.equal(await page.locator('#industry-relations-rank-page option').count(), 4);
    const codes = [];
    for (let i = 0; i < 4; i += 1) {
      await page.selectOption('#industry-relations-rank-page', String(i));
      const items = await page.locator('#industry-relations-ranks button').evaluateAll(nodes => nodes.map(node => node.dataset.peer));
      codes.push(...items);
    }
    assert.equal(codes.length, 30);
    assert.equal(new Set(codes).size, 30);
    assert.match(await page.locator('#industry-relations-rank-note').innerText(), /25.*30/);
    await page.locator('#industry-relations-rank-prev').click();
    assert.equal(await page.locator('#industry-relations-rank-page').inputValue(), '2');
    await page.selectOption('#industry-relations-window', '10');
    assert.match(await page.locator('#industry-relations-sample').innerText(), /10.*10/);
    const peerInput = page.locator('#industry-relations-peer');
    await peerInput.fill('银行');
    await page.getByRole('option', { name: /银行/ }).click();
    assert.match(await peerInput.inputValue(), /银行/);
    assert.match(await page.locator('#industry-relations-peer-label').innerText(), /银行/);
    const performance = page.locator('#industry-relations-performance');
    const bounds = await performance.boundingBox();
    assert.ok(bounds.width > 100);
    await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + 30);
    const readout = page.locator('#industry-relations-performance-readout');
    await page.waitForFunction(() => /2026-/.test(document.querySelector('#industry-relations-performance-readout').textContent));
    const initialPoint = await readout.innerText();
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + 30, { steps: 7 });
    await page.mouse.up();
    assert.notEqual(await readout.innerText(), initialPoint);
    assert.match(await readout.innerText(), /银行.*%/);
    const rolling = page.locator('#industry-relations-rolling');
    const rollingBounds = await rolling.boundingBox();
    await page.mouse.move(rollingBounds.x + rollingBounds.width * 0.7, rollingBounds.y + 25);
    await page.mouse.down();
    await page.mouse.move(rollingBounds.x + rollingBounds.width * 0.85, rollingBounds.y + 25, { steps: 4 });
    await page.mouse.up();
    assert.match(await page.locator('#industry-relations-rolling-readout').innerText(), /2026-.*Pearson.*有效日/);
    await page.screenshot({ path: 'quote_review/daily-review/industry-desktop.png' });
    await page.getByRole('tab', { name: '概念相关性' }).click();
    assert.equal(await page.locator('#concept-relations-window').inputValue(), '60');
    assert.equal(await industry.isVisible(), false);
    await page.getByRole('tab', { name: '行业与大盘' }).click();
    assert.equal(await page.locator('#factor-market-panel').isVisible(), true);
    assert.equal(await conceptPanel.isVisible(), false);
    assert.match(await page.locator('#industry-market-range').innerText(), /2026-12-09/);
    assert.match(await page.locator('#industry-market-sample').innerText(), /20.*20/);
    assert.equal(await page.locator('#industry-market-ranks tr').count(), 7);
    assert.match(await page.locator('#industry-market-index').inputValue(), /沪深300/);
    await page.selectOption('#industry-market-window', '60');
    assert.match(await page.locator('#industry-market-sample').innerText(), /60.*60/);
    await page.locator('#industry-market-ranks').getByRole('button', { name: /中证1000/ }).click();
    assert.match(await page.locator('#industry-market-index').inputValue(), /中证1000/);
    assert.ok((await page.locator('#industry-market-performance').boundingBox()).width > 100);
    await page.screenshot({ path: 'quote_review/daily-review/industry-market-desktop.png' });
    await page.getByRole('tab', { name: '涨停因子' }).click();
    assert.equal(await conceptPanel.isVisible(), false);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 880 } });
    mobile.on('pageerror', error => issues.push(error.message));
    await mobile.goto(url + '#limit-factor');
    await mobile.waitForSelector('#factor-rows tr');
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await mobile.screenshot({ path: 'quote_review/daily-review/factor-mobile.png' });
    assert.deepEqual(issues, []);
    console.log(JSON.stringify({ latestNumbers, historicalNumbers, issues }));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
