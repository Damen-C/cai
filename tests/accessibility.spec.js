const { expect, test } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('homepage has no WCAG 2.0 or 2.1 A/AA accessibility violations', async ({ page }) => {
  await page.route('https://api.rss2json.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': '*',
      },
      body: JSON.stringify({
        status: 'ok',
        items: [{
          title: 'Mock Medium post',
          link: 'https://medium.com/@cd_24/mock-post',
          description: 'A mock post for the accessibility scan.',
        }],
      }),
    }),
  );

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect(page.locator('[data-dynamic-container="true"] h3')).toHaveText('Mock Medium post');

  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  const details = violations.map((violation) => ({
    id: violation.id,
    severity: violation.impact,
    recommendedFix: violation.help,
    helpUrl: violation.helpUrl,
    affectedElements: violation.nodes.map((node) => ({
      target: node.target,
      html: node.html,
      recommendedFix: node.failureSummary,
    })),
  }));

  expect(violations, `Accessibility violations:\n${JSON.stringify(details, null, 2)}`).toEqual([]);
});
