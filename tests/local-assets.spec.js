const { expect, test } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

const repositoryRoot = path.resolve(__dirname, '..');
const indexPath = path.join(repositoryRoot, 'index.html');

test('all active local src and href references point to files', async ({ page }) => {
  await page.route('https://api.rss2json.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': '*',
      },
      body: JSON.stringify({ status: 'ok', items: [] }),
    }),
  );

  const mediumFeedResponse = page.waitForResponse((response) =>
    response.url().startsWith('https://api.rss2json.com/'),
  );
  await page.goto(pathToFileURL(indexPath).href);
  await mediumFeedResponse;

  const references = await page.locator('[src], [href]').evaluateAll((elements) =>
    elements.flatMap((element) =>
      ['src', 'href']
        .filter((attribute) => element.hasAttribute(attribute))
        .map((attribute) => ({
          attribute,
          value: element.getAttribute(attribute),
        })),
    ),
  );

  const missingReferences = references.filter(({ value }) => {
    const reference = value.trim();
    if (!reference || reference.startsWith('#') || reference.startsWith('//') || /^mailto:/i.test(reference)) {
      return false;
    }

    const targetUrl = new URL(reference, pathToFileURL(indexPath));
    if (targetUrl.protocol !== 'file:') {
      return false;
    }

    targetUrl.search = '';
    targetUrl.hash = '';

    const targetPath = reference.startsWith('/')
      ? path.resolve(repositoryRoot, decodeURIComponent(targetUrl.pathname.slice(1)))
      : fileURLToPath(targetUrl);
    const relativePath = path.relative(repositoryRoot, targetPath);
    const isWithinRepository = relativePath !== '..'
      && !relativePath.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relativePath);

    return !isWithinRepository || !fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile();
  });

  expect(
    missingReferences,
    `Missing local file reference(s):\n${missingReferences
      .map(({ attribute, value }) => `- ${attribute}="${value}"`)
      .join('\n')}`,
  ).toEqual([]);
});
