const { expect, test } = require('@playwright/test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('retries a failed Medium feed request without hiding static articles', async ({ page }) => {
  let requestCount = 0;

  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;

    if (requestCount === 1) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
        },
        body: JSON.stringify({ status: 'error' }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': '*',
      },
      body: JSON.stringify({
        status: 'ok',
        items: [{
          title: 'Recovered Medium post',
          link: 'https://medium.com/@cd_24/recovered-post',
          description: 'A mocked post returned after the feed retry.',
        }],
      }),
    });
  });

  const firstFeedResponse = page.waitForResponse((response) =>
    response.url().startsWith('https://api.rss2json.com/'),
  );
  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await firstFeedResponse;

  const staticArticles = page.locator('.blog-post-static');
  await expect(staticArticles).toHaveCount(2);
  await expect(staticArticles.nth(0)).toBeVisible();
  await expect(staticArticles.nth(1)).toBeVisible();

  await expect.soft(
    page.locator('[data-dynamic-container="true"] h3'),
  ).toHaveText('Recovered Medium post');
  expect.soft(requestCount).toBe(2);
});

const fulfillFeedError = (route, status, headers = {}) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': '*',
      ...headers,
    },
    body: JSON.stringify({ status: 'error' }),
  });

const expectStaticArticlesVisible = async (page) => {
  const staticArticles = page.locator('.blog-post-static');
  await expect(staticArticles).toHaveCount(2);
  await expect(staticArticles.nth(0)).toBeVisible();
  await expect(staticArticles.nth(1)).toBeVisible();
};

const expectFeedFallback = (page) =>
  expect(page.locator('[data-dynamic-container="true"] .blog-placeholder'))
    .toHaveText('Unable to load Medium posts at the moment.');

const mockMediumBodyFailure = async (page, failure) => {
  await page.addInitScript((failure) => {
    const originalFetch = window.fetch;
    window.feedRequestCount = 0;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://api.rss2json.com/')) {
        return originalFetch(input, init);
      }

      window.feedRequestCount += 1;
      if (window.feedRequestCount > 1) {
        return Response.json({
          status: 'ok',
          items: [{ title: 'Recovered article', link: 'https://medium.com/@cd_24/recovered', description: 'Recovered' }],
        });
      }

      const partial = '{"status":';
      if (failure === 'malformed') {
        return new Response(partial, { status: 200 });
      }

      // Headers arrive successfully, then the stream fails after the first chunk.
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(partial));
        },
        pull(controller) {
          controller.error(new TypeError('Connection interrupted'));
        },
      });
      return new Response(stream, { status: 200 });
    };
  }, failure);
};

test('retries an interrupted Medium response body after HTTP 200', async ({ page }) => {
  await mockMediumBodyFailure(page, 'interrupted');
  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);

  await expect(page.locator('[data-dynamic-container="true"] h3')).toHaveText('Recovered article');
  await expectStaticArticlesVisible(page);
  expect(await page.evaluate(() => window.feedRequestCount)).toBe(2);
});

test('does not retry a complete Medium response containing malformed JSON', async ({ page }) => {
  await mockMediumBodyFailure(page, 'malformed');
  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);

  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  expect(await page.evaluate(() => window.feedRequestCount)).toBe(1);
});

test('stops after three failed Medium feed attempts and preserves static articles', async ({ page }) => {
  let requestCount = 0;

  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;
    await fulfillFeedError(route, 503);
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  expect(requestCount).toBe(3);
});

test('does not retry a non-retryable Medium feed 404 and preserves static articles', async ({ page }) => {
  let requestCount = 0;

  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;
    await fulfillFeedError(route, 404);
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  expect(requestCount).toBe(1);
});

test('stops when Medium Retry-After exceeds the automatic wait budget', async ({ page }) => {
  let requestCount = 0;

  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;
    await fulfillFeedError(route, 429, {
      'Retry-After': '15',
      'Access-Control-Expose-Headers': 'Retry-After',
    });
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  expect(requestCount).toBe(1);
});

test('does not render a duplicate static article with a URL fragment', async ({ page }) => {
  const staticUrl = 'https://medium.com/@cd_24/bert-vs-lstm-performances-in-sentiment-classification-b82075184d60';

  await page.route('https://api.rss2json.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        status: 'ok',
        items: [
          { title: 'Static duplicate', link: `${staticUrl}#fragment`, description: 'Duplicate of a static article.' },
          { title: 'Another Medium post', link: 'https://medium.com/@cd_24/another-post', description: 'A new article.' },
        ],
      }),
    }),
  );

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect(page.locator('[data-dynamic-container="true"] h3').filter({ hasText: 'Another Medium post' })).toHaveCount(1);
  await expectStaticArticlesVisible(page);

  const matchingArticles = page.locator('#blogsList .blog-post').filter({
    has: page.locator(`a[href="${staticUrl}"], a[href="${staticUrl}#fragment"]`),
  });
  await expect(matchingArticles).toHaveCount(1);
});

test('does not render duplicate dynamic articles with query or fragment variants', async ({ page }) => {
  const articleUrl = 'https://medium.com/@cd_24/new-article';

  await page.route('https://api.rss2json.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        status: 'ok',
        items: [
          { title: 'New Medium article', link: articleUrl, description: 'A new article.' },
          { title: 'Query variant', link: `${articleUrl}?source=feed`, description: 'The same article.' },
          { title: 'Fragment variant', link: `${articleUrl}#fragment`, description: 'The same article.' },
        ],
      }),
    }),
  );

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect(page.locator('[data-dynamic-container="true"] h3').filter({ hasText: 'New Medium article' })).toHaveCount(1);
  await expectStaticArticlesVisible(page);

  const matchingArticles = page.locator('#blogsList .blog-post').filter({
    has: page.locator(`a[href="${articleUrl}"], a[href="${articleUrl}?source=feed"], a[href="${articleUrl}#fragment"]`),
  });
  await expect(matchingArticles).toHaveCount(1);
});

const setupMediumTiming = async (page, randomValue) => {
  const startTime = new Date('2024-01-01T00:00:00.000Z');
  await page.clock.install({ time: startTime });
  await page.clock.pauseAt(new Date(startTime.getTime() + 60000));
  await page.addInitScript((jitter) => {
    Math.random = () => jitter;
    window.mediumTiming = { requests: [], timers: [] };

    const originalSetTimeout = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => {
      window.mediumTiming.timers.push({ delay, at: performance.now() });
      return originalSetTimeout(callback, delay, ...args);
    };

    const originalFetch = window.fetch;
    window.fetch = (...args) => {
      const request = { startedAt: performance.now(), abortedAt: null, rejection: null };
      window.mediumTiming.requests.push(request);
      args[1].signal.addEventListener('abort', () => {
        request.abortedAt = performance.now();
      });
      const result = originalFetch(...args);
      result.catch((error) => {
        request.rejection = error.name;
      });
      return result;
    };
  }, randomValue);
};

const mediumTiming = (page) => page.evaluate(() => window.mediumTiming);

test('aborts each timed-out Medium request after five seconds and exhausts three attempts', async ({ page }) => {
  let requestCount = 0;
  await setupMediumTiming(page, 0);
  await page.route('https://api.rss2json.com/**', () => {
    requestCount += 1;
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await expect.poll(() => requestCount).toBe(attempt + 1);
    await page.clock.runFor(4999);
    expect((await mediumTiming(page)).requests[attempt].abortedAt).toBeNull();

    await page.clock.runFor(1);
    await expect.poll(async () => (await mediumTiming(page)).requests[attempt].rejection).toBe('AbortError');
    const request = (await mediumTiming(page)).requests[attempt];
    expect(request.abortedAt - request.startedAt).toBe(5000);
  }

  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  await page.clock.runFor(10000);
  expect(requestCount).toBe(3);
});

test('waits for a valid Retry-After before recovering the Medium feed', async ({ page }) => {
  let requestCount = 0;
  await setupMediumTiming(page, 0.5);
  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await fulfillFeedError(route, 429, {
        'Retry-After': '3',
        'Access-Control-Expose-Headers': 'Retry-After',
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        status: 'ok',
        items: [{
          title: 'Retry-After recovery',
          link: 'https://medium.com/@cd_24/retry-after-recovery',
          description: 'A mocked post after the requested wait.',
        }],
      }),
    });
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect.poll(async () => (await mediumTiming(page)).timers.some((timer) => timer.delay === 3000)).toBe(true);
  await page.clock.runFor(2999);
  expect(requestCount).toBe(1);
  expect((await mediumTiming(page)).requests).toHaveLength(1);

  await page.clock.runFor(1);
  await expect(page.locator('[data-dynamic-container="true"] h3')).toHaveText('Retry-After recovery');
  await expectStaticArticlesVisible(page);
  expect(requestCount).toBe(2);
});

test('enforces the overall deadline when a retry timer runs late', async ({ page }) => {
  let requestCount = 0;
  let firstRoute;
  await setupMediumTiming(page, 0.5);
  await page.route('https://api.rss2json.com/**', (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      firstRoute = route;
    }
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect.poll(() => requestCount).toBe(1);
  await page.clock.runFor(4000);
  await fulfillFeedError(firstRoute, 429, {
    'Retry-After': '3',
    'Access-Control-Expose-Headers': 'Retry-After',
  });
  await expect.poll(async () => (await mediumTiming(page)).timers.some((timer) => timer.delay === 3000)).toBe(true);

  // Simulate a throttled tab: the permitted three-second wait fires eight seconds late.
  await page.clock.fastForward(11000);
  await expect.poll(() => requestCount).toBe(2);
  await page.clock.runFor(5000);
  await expect.poll(async () => (await mediumTiming(page)).requests[1].rejection).toBe('AbortError');
  await expect.poll(async () => (await mediumTiming(page)).timers.some((timer) => timer.delay === 1000)).toBe(true);
  await page.clock.runFor(1000);
  await expect.poll(() => requestCount).toBe(3);

  await page.clock.runFor(3999);
  expect((await mediumTiming(page)).requests[2].abortedAt).toBeNull();
  await page.clock.runFor(1);
  await expect.poll(async () => (await mediumTiming(page)).requests[2].rejection).toBe('AbortError');
  const requests = (await mediumTiming(page)).requests;
  expect(requests[2].abortedAt - requests[0].startedAt).toBe(25000);
  expect(requests[2].abortedAt - requests[2].startedAt).toBe(4000);

  await expectFeedFallback(page);
  await expectStaticArticlesVisible(page);
  await page.clock.runFor(10000);
  expect(requestCount).toBe(3);
});

test('allows each individual wait within the limit even when combined waits exceed ten seconds', async ({ page }) => {
  let requestCount = 0;
  await setupMediumTiming(page, 0.5);
  await page.route('https://api.rss2json.com/**', async (route) => {
    requestCount += 1;
    if (requestCount <= 2) {
      await fulfillFeedError(route, 429, {
        'Retry-After': '6',
        'Access-Control-Expose-Headers': 'Retry-After',
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        status: 'ok',
        items: [{
          title: 'Recovered after individual waits',
          link: 'https://medium.com/@cd_24/individual-waits',
          description: 'A mocked post after two permitted waits.',
        }],
      }),
    });
  });

  await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href);
  await expect.poll(async () => (await mediumTiming(page)).timers.filter((timer) => timer.delay === 6000).length).toBe(1);
  await page.clock.runFor(6000);
  await expect.poll(() => requestCount).toBe(2);
  await expect.poll(async () => {
    const waits = (await mediumTiming(page)).timers.filter((timer) => timer.delay === 6000).length;
    const placeholder = page.locator('[data-dynamic-container="true"] .blog-placeholder');
    return waits === 2 || await placeholder.textContent() === 'Unable to load Medium posts at the moment.';
  }).toBe(true);
  await page.clock.runFor(6000);

  await expectStaticArticlesVisible(page);
  await expect.soft(page.locator('[data-dynamic-container="true"] h3')).toHaveText('Recovered after individual waits');
  expect.soft(requestCount).toBe(3);
});
