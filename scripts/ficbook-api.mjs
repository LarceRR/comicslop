import { chromium } from 'patchright';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import ora from 'ora';

const BASE_URL = 'https://ficbook.net';
const MIN_REQUEST_INTERVAL_MS = 3_000;
const MAX_LIMIT = 20;
const MAX_FILTER_PAGES = 10;
const SIZE_CATEGORIES = ['Драббл', 'Мини', 'Миди', 'Макси'];
const USER_DATA_DIR = process.env.FICBOOK_USER_DATA_DIR ?? './.ficbook-profile';
const PREVIEW_WORDS = Number(process.env.FICBOOK_PREVIEW_WORDS ?? 50);
const SKIP_PREVIEW = process.env.FICBOOK_SKIP_PREVIEW === '1';

class AppError extends Error {}

let browserContext = null;
let page = null;
let lastNavigationAt = 0;

async function getPage(status = () => {}) {
  if (!browserContext) {
    status('Запуск Chrome...');
    const launchOptions = {
      headless: process.env.FICBOOK_HEADLESS !== 'false',
      channel: 'chrome',
      locale: 'ru-RU',
      timezoneId: 'Europe/Moscow',
      viewport: null,
    };
    browserContext = await chromium.launchPersistentContext(USER_DATA_DIR, launchOptions);
    browserContext.on('close', () => {
      browserContext = null;
      page = null;
    });
    page = browserContext.pages()[0] ?? (await browserContext.newPage());
    status('Chrome готов');
  } else if (!page || page.isClosed()) {
    page = browserContext.pages()[0] ?? (await browserContext.newPage());
  }
  return page;
}

async function openPage(path, status = () => {}) {
  const browserPage = await getPage(status);
  const jitter = Math.floor(Math.random() * 1_500);
  const delay = MIN_REQUEST_INTERVAL_MS + jitter - (Date.now() - lastNavigationAt);
  if (delay > 0) {
    status(`Пауза ${(delay / 1000).toFixed(1)}с (анти-бан)...`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  lastNavigationAt = Date.now();

  status(`Открытие ${path}...`);
  const response = await browserPage.goto(new URL(path, BASE_URL).toString(), {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  });

  status('Ожидание networkidle (Cloudflare проверяет)...');
  try {
    await browserPage.waitForLoadState('networkidle', { timeout: 20_000 });
  } catch {
    /* ignore */
  }

  status('Проверка Cloudflare...');
  if (response?.status() === 403) {
    const stillChallenged = await browserPage
      .locator(
        'iframe[src*="captcha"], iframe[src*="challenge"], input[name*="captcha"], #challenge-form, .cf-browser-verification',
      )
      .count();
    if (stillChallenged > 0) {
      throw new AppError(
        'Ficbook requires a manual security check (Cloudflare challenge did not pass automatically)',
      );
    }
    throw new AppError('Ficbook denied automated browsing with HTTP 403');
  }
  if (response && response.status() >= 400) {
    throw new AppError(`Ficbook returned HTTP ${response.status()}`);
  }

  const currentUrl = new URL(browserPage.url());
  if (
    currentUrl.protocol !== 'https:' ||
    (currentUrl.hostname !== 'ficbook.net' && !currentUrl.hostname.endsWith('.ficbook.net'))
  ) {
    throw new AppError('Ficbook redirected the browser outside its domain');
  }

  const title = await browserPage.title();
  const hasChallenge = await browserPage
    .locator(
      'iframe[src*="captcha"], iframe[src*="challenge"], input[name*="captcha"], #challenge-form, .cf-browser-verification',
    )
    .count();
  if (
    hasChallenge ||
    /captcha|challenge/i.test(currentUrl.pathname) ||
    /just a moment|attention required|checking your browser|проверка безопасности/i.test(title)
  ) {
    throw new AppError('Ficbook requires a manual security check');
  }
  return browserPage;
}

async function extractPreview(browserPage, maxWords = PREVIEW_WORDS) {
  const selectors = [
    '#part_content',
    '#chapter-content',
    '.chapter-content',
    '.chapter-text',
    '.text-content',
    '.fanfic-text',
    '.part-content',
    'article .text',
    '.content .text',
    '.chapter .text',
  ];
  let text = '';
  for (const sel of selectors) {
    try {
      const loc = browserPage.locator(sel).first();
      if ((await loc.count()) > 0) {
        const t = await loc.innerText({ timeout: 2_000 }).catch(() => '');
        if (t && t.trim().length > 100) {
          text = t.trim();
          break;
        }
      }
    } catch {
      /* ignore selector */
    }
  }
  if (!text) {
    text = await browserPage
      .evaluate(() => {
        const candidates = [];
        for (const el of document.querySelectorAll('div, article, section')) {
          if (el.querySelector('h1')) continue;
          const ps = el.querySelectorAll('p');
          if (ps.length >= 2) {
            const len = Array.from(ps).reduce((s, p) => s + (p.innerText || '').length, 0);
            if (len > 200) candidates.push({ el, len });
          }
        }
        candidates.sort((a, b) => b.len - a.len);
        return candidates[0]?.el.innerText?.trim() || '';
      })
      .catch(() => '');
  }
  if (!text) return null;
  const words = text.split(/\s+/).filter(Boolean);
  return {
    preview: words.slice(0, maxWords).join(' '),
    totalWords: words.length,
    truncated: words.length > maxWords,
  };
}

function normalizeText(text) {
  return text.normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ').trim();
}

function getSizeCategory(size) {
  const declaredCategory = size.match(
    /(?:^|\s)(?:планируется\s+)?(драббл|мини|миди|макси)(?=$|[\s,])/i,
  )?.[1];
  if (declaredCategory) {
    return SIZE_CATEGORIES.find(
      (category) => normalizeText(category) === normalizeText(declaredCategory),
    );
  }

  const pageCountMatch = size.match(/([\d][\d \u00a0]*)\s+страниц(?:а|ы)?/i);
  if (!pageCountMatch) return null;

  const pageCount = Number(pageCountMatch[1].replace(/\D/g, ''));
  if (pageCount <= 1) return 'Драббл';
  if (pageCount <= 20) return 'Мини';
  if (pageCount <= 70) return 'Миди';
  return 'Макси';
}

function matchesFilters(fic, filters) {
  const normalizedTags = fic.tags.map(normalizeText);
  return (
    (!filters.sizeCategories.length || filters.sizeCategories.includes(fic.sizeCategory)) &&
    filters.tags.every((tag) => normalizedTags.includes(normalizeText(tag)))
  );
}

async function readSearchCards(browserPage) {
  const cards = await browserPage.locator('article.fanfic-inline').evaluateAll((articles) =>
    articles.map((article) => {
      const titleLink = article.querySelector('h3 a[href*="/readfic/"]');
      if (!titleLink) return null;

      const fields = new Map();
      for (const term of article.querySelectorAll('dt')) {
        const value = term.nextElementSibling;
        if (value) fields.set(term.innerText.trim().replace(/:$/, ''), value.innerText.trim());
      }

      const url = new URL(titleLink.getAttribute('href'), location.origin);
      const author = article.querySelector('a[href*="/authors/"]');
      return {
        id: url.pathname.split('/').filter(Boolean)[1] ?? null,
        title: titleLink.innerText.trim(),
        url: `${location.origin}${url.pathname}`,
        author: author?.innerText.trim() || fields.get('Автор') || null,
        fandoms: (fields.get('Фэндом') ?? '')
          .split(/\s{2,}/)
          .map((value) => value.trim())
          .filter(Boolean),
        pairings: fields.get('Пэйринг и персонажи') ?? null,
        size: fields.get('Размер') ?? null,
        tags: Array.from(article.querySelectorAll('a[href^="/tags/"]'))
          .map((tag) => tag.innerText.trim())
          .filter(Boolean),
      };
    }),
  );
  return cards
    .filter(Boolean)
    .map((fic) => ({ ...fic, sizeCategory: getSizeCategory(fic.size ?? '') }));
}

async function search(query, pageNumber, limit, filters) {
  const s = ora('Открытие главной страницы...').start();
  try {
    let browserPage = await openPage('/', (msg) => {
      s.text = msg;
    });

    s.text = 'Ввод запроса в поиск...';
    const searchBox = browserPage.getByRole('searchbox').first();
    await searchBox.fill(query);
    await searchBox.press('Enter');

    s.text = 'Ожидание поисковых подсказок...';
    const resultsLink = browserPage.locator('a[href^="/search_fanfics?query="]').first();
    try {
      await resultsLink.waitFor({ state: 'visible', timeout: 15_000 });
    } catch {
      throw new AppError(
        'Ficbook did not render search suggestions; automated access may be blocked or its UI may have changed',
      );
    }

    s.text = 'Переход к результатам поиска...';
    await resultsLink.click();
    await browserPage.waitForLoadState('domcontentloaded');

    if (pageNumber > 1) {
      s.text = `Переход на страницу ${pageNumber}...`;
      const pageLink = browserPage.locator(`a[href*="p=${pageNumber}"]`).first();
      await pageLink.waitFor({ state: 'visible', timeout: 15_000 });
      await pageLink.click();
      await browserPage.waitForLoadState('domcontentloaded');
    }

    let result = [];
    let currentPage = pageNumber;
    let pagesScanned = 0;
    const hasFilters = filters.sizeCategories.length > 0 || filters.tags.length > 0;
    const pageLimit = hasFilters ? MAX_FILTER_PAGES : 1;

    while (pagesScanned < pageLimit) {
      s.text = `Сбор карточек результатов (страница ${currentPage})...`;
      const cards = await readSearchCards(browserPage);
      pagesScanned++;

      if (cards.length === 0) {
        if (pagesScanned === 1) {
          const emptyResult = await browserPage
            .getByText(/ничего не найдено|фанфики не найдены|по вашему запросу ничего/i)
            .count();
          if (emptyResult > 0) {
            s.succeed('Ничего не найдено');
            return [];
          }
          throw new AppError('Could not find Ficbook search result cards in the rendered page');
        }
        break;
      }

      result.push(...cards.filter((fic) => matchesFilters(fic, filters)));
      if (result.length >= limit || !hasFilters || pagesScanned >= pageLimit) break;

      currentPage++;
      const nextUrl = new URL(browserPage.url());
      nextUrl.searchParams.set('p', String(currentPage));
      nextUrl.hash = 'result';
      const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
      browserPage = await openPage(nextPath, (msg) => {
        s.text = `Страница ${currentPage}: ${msg}`;
      });
    }

    const limitedResult = result.slice(0, limit);
    s.succeed(`Найдено результатов: ${limitedResult.length}; просмотрено страниц: ${pagesScanned}`);
    return limitedResult;
  } catch (err) {
    if (s.isSpinning) s.fail(err.message);
    throw err;
  }
}

async function readFicDetails(browserPage) {
  if (!/\/readfic\/[^/]+/.test(new URL(browserPage.url()).pathname)) {
    throw new AppError('Ficbook work was not found');
  }

  const details = await browserPage.locator('section.chapter-info > header').evaluate((header) => {
    const title = header.querySelector('h1')?.innerText.trim();
    if (!title) return null;

    const fields = {};
    for (const label of header.querySelectorAll('strong')) {
      const name = label.innerText.trim().replace(/:$/, '');
      const value = label.parentElement?.innerText.replace(label.innerText, '').trim();
      if (value) fields[name] = value;
    }

    const author = Array.from(header.querySelectorAll('a[href*="/authors/"]'))
      .map((link) => link.innerText.trim())
      .find(Boolean);
    const factLines = (header.querySelector(':scope > div')?.innerText ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    return {
      title,
      author: author ?? null,
      fandoms: fields['Фэндом'] ? [fields['Фэндом']] : [],
      pairings: fields['Пэйринг и персонажи'] ?? null,
      size: fields['Размер'] ?? null,
      tags: Array.from(header.querySelectorAll('a[href^="/tags/"]'))
        .map((tag) => tag.innerText.trim())
        .filter(Boolean),
      genre:
        factLines.find((line) => ['Джен', 'Гет', 'Слэш', 'Фемслэш', 'Смешанная'].includes(line)) ??
        null,
      rating: factLines.find((line) => /^(G|PG|PG-13|R|NC-17|NC-21|NC-18)$/i.test(line)) ?? null,
      status:
        factLines.find((line) => /^(Завершён|В процессе|Заморожен|Закончен)$/i.test(line)) ?? null,
    };
  });

  if (!details) throw new AppError('Could not find Ficbook work metadata on this page');
  details.sizeCategory = getSizeCategory(details.size ?? '');

  const currentUrl = new URL(browserPage.url());
  const isChapterPage = /\/readfic\/[^/]+\/\d+$/.test(currentUrl.pathname);
  if (
    isChapterPage &&
    (await browserPage
      .getByRole('dialog')
      .getByText(/текст фанфика не предназначен для лиц младше 18 лет/i)
      .count()) > 0
  ) {
    throw new AppError('Ficbook is waiting for manual confirmation of its 18+ notice');
  }
  const preview = isChapterPage ? await extractPreview(browserPage) : null;

  const result = {
    id: currentUrl.pathname.split('/').filter(Boolean)[1],
    ...details,
    url: `${BASE_URL}${currentUrl.pathname}`,
  };
  if (preview) {
    result.preview = preview.preview;
    result.totalWords = preview.totalWords;
    result.previewTruncated = preview.truncated;
  }
  return result;
}

/**
 * Ищет ссылку на первую главу фанфика.
 * Работает и для однострочных (где ID главы = ID фанфика),
 * и для многочастных работ.
 */
async function findFirstChapterLink(browserPage, ficId) {
  const chapterPattern = new RegExp(`^/readfic/${ficId}/\\d+`);

  const tryHref = (href) => {
    if (!href) return null;
    try {
      const resolved = new URL(href, BASE_URL);
      if (
        resolved.hostname === new URL(BASE_URL).hostname &&
        chapterPattern.test(resolved.pathname)
      ) {
        return resolved.pathname + resolved.search + resolved.hash;
      }
    } catch {
      /* ignore */
    }
    return null;
  };

  // 1. Кнопка «Начать читать» / «Читать» по тексту
  for (const name of [/^Начать читать$/i, /^Начать чтение$/i, /^Читать$/i]) {
    const link = browserPage.getByRole('link', { name }).first();
    if ((await link.count()) > 0) {
      const href = tryHref(await link.getAttribute('href'));
      if (href) return href;
    }
  }

  // 2. Старый селектор (на случай, если ещё существует)
  const partLink = browserPage.locator('a.part-link').first();
  if ((await partLink.count()) > 0) {
    const href = tryHref(await partLink.getAttribute('href'));
    if (href) return href;
  }

  // 3. Любая ссылка на главу этого фанфика
  const links = browserPage.locator(`a[href*="/readfic/${ficId}/"]`);
  const count = await links.count();
  for (let i = 0; i < count; i++) {
    const href = tryHref(await links.nth(i).getAttribute('href'));
    if (href) return href;
  }

  return null;
}

async function extractFirstChapterPreview(browserPage, ficId) {
  const chapterPath = new URL(browserPage.url()).pathname;
  const chapterPagePattern = new RegExp(`/readfic/${ficId}/\\d+$`);

  const ageNotice = browserPage
    .getByRole('dialog')
    .getByText(/текст фанфика не предназначен для лиц младше 18 лет/i);
  if ((await ageNotice.count()) > 0) {
    throw new AppError('Ficbook is waiting for manual confirmation of its 18+ notice');
  }

  // Уже на странице главы — просто извлекаем
  if (chapterPagePattern.test(chapterPath)) return extractPreview(browserPage);

  const chapterHref = await findFirstChapterLink(browserPage, ficId);
  if (!chapterHref) return null;

  const page = await openPage(chapterHref, () => {});

  const chapterAgeNotice = page
    .getByRole('dialog')
    .getByText(/текст фанфика не предназначен для лиц младше 18 лет/i);
  if ((await chapterAgeNotice.count()) > 0) {
    throw new AppError('Ficbook is waiting for manual confirmation of its 18+ notice');
  }

  return extractPreview(page);
}

async function ficDetails(path) {
  const s = ora(`Загрузка ${path}...`).start();
  try {
    const browserPage = await openPage(path, (msg) => {
      s.text = msg;
    });
    s.text = 'Извлечение метаданных...';
    const details = await readFicDetails(browserPage);

    // Если превью ещё не получено — идём в первую главу
    if (!details.preview) {
      s.text = 'Загрузка превью...';
      try {
        const preview = await extractFirstChapterPreview(browserPage, details.id);
        if (preview) {
          details.preview = preview.preview;
          details.totalWords = preview.totalWords;
          details.previewTruncated = preview.truncated;
        }
      } catch (err) {
        s.warn(`Не удалось загрузить превью: ${err.message.slice(0, 100)}`);
      }
    }

    s.succeed(`Загружен: ${details.title}`);
    return details;
  } catch (err) {
    if (s.isSpinning) s.fail(err.message);
    throw err;
  }
}

async function randomFic() {
  const s = ora('Открытие главной...').start();
  try {
    const browserPage = await openPage('/', (msg) => {
      s.text = msg;
    });

    s.text = 'Поиск ссылки "Случайная работа"...';
    await browserPage.getByRole('searchbox').first().click();
    await browserPage.getByRole('link', { name: /Случайная работа/ }).click();
    await browserPage.waitForLoadState('domcontentloaded');

    s.text = 'Ожидание networkidle...';
    try {
      await browserPage.waitForLoadState('networkidle', { timeout: 20_000 });
    } catch {
      /* ignore */
    }

    s.text = 'Извлечение метаданных...';
    if (!/\/readfic\/[^/]+/.test(new URL(browserPage.url()).pathname)) {
      throw new AppError('Ficbook random-work link did not open a fic');
    }
    const details = await readFicDetails(browserPage);

    // Загружаем превью с первой главы
    if (!details.preview) {
      s.text = 'Загрузка превью...';
      try {
        const preview = await extractFirstChapterPreview(browserPage, details.id);
        if (preview) {
          details.preview = preview.preview;
          details.totalWords = preview.totalWords;
          details.previewTruncated = preview.truncated;
        }
      } catch (err) {
        s.warn(`Не удалось загрузить превью: ${err.message.slice(0, 100)}`);
      }
    }

    s.succeed(`Случайный фанфик: ${details.title}`);
    return details;
  } catch (err) {
    if (s.isSpinning) s.fail(err.message);
    throw err;
  }
}

async function fetchPreviews(items) {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const s = ora(`Превью ${i + 1}/${items.length}: ${item.title.slice(0, 40)}...`).start();
    try {
      const p = await openPage(`/readfic/${item.id}`, (msg) => {
        s.text = `Превью ${i + 1}/${items.length}: ${msg}`;
      });
      s.text = `Превью ${i + 1}/${items.length}: извлечение метаданных...`;
      const details = await readFicDetails(p);
      s.text = `Превью ${i + 1}/${items.length}: извлечение текста...`;
      const preview = await extractFirstChapterPreview(p, item.id);
      if (!preview) {
        s.warn(`Превью ${i + 1}/${items.length}: текст главы недоступен`);
        continue;
      }
      Object.assign(item, {
        preview: preview.preview,
        totalWords: preview.totalWords,
        previewTruncated: preview.truncated,
        genre: details.genre,
        rating: details.rating,
        status: details.status,
      });
      s.succeed(`Превью ${i + 1}/${items.length} (${preview.totalWords} слов)`);
    } catch (err) {
      s.warn(`Превью ${i + 1}/${items.length}: ${err.message.slice(0, 80)}`);
    }
  }
}

function printFic(fic, index) {
  const prefix = index !== undefined ? `\n[${index}] ` : '\n';
  console.log(`${prefix}${fic.title}`);
  if (fic.author) console.log(`  Автор:    ${fic.author}`);
  if (fic.url) console.log(`  URL:      ${fic.url}`);
  if (fic.fandoms?.length) console.log(`  Фэндом:   ${fic.fandoms.join(', ')}`);
  if (fic.pairings) console.log(`  Пэйринг:  ${fic.pairings}`);
  if (fic.sizeCategory) console.log(`  Размерность: ${fic.sizeCategory}`);
  if (fic.size) console.log(`  Размер:   ${fic.size}`);
  if (fic.rating) console.log(`  Рейтинг:  ${fic.rating}`);
  if (fic.status) console.log(`  Статус:   ${fic.status}`);
  if (fic.genre) console.log(`  Жанр:     ${fic.genre}`);
  if (fic.tags?.length) console.log(`  Теги:     ${fic.tags.join(', ')}`);
  if (fic.preview) {
    const suffix = fic.previewTruncated ? ` ... (всего ~${fic.totalWords} слов)` : '';
    console.log(`  Превью:   ${fic.preview}${suffix}`);
  }
}

async function shutdown() {
  if (browserContext) {
    try {
      await browserContext.close();
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  const rl = createInterface({ input, output });
  const ask = (q) => rl.question(q);

  try {
    let running = true;
    while (running) {
      console.log('\n=== Ficbook CLI ===');
      console.log('1. Поиск фанфика');
      console.log('2. Случайный фанфик');
      console.log('0. Выход');
      const choice = (await ask('> ')).trim();

      if (choice === '0' || choice === 'q' || choice === 'exit') {
        running = false;
        continue;
      }

      if (choice === '1') {
        const query = (await ask('Поисковый запрос (2–200 символов): ')).trim();
        if (query.length < 2 || query.length > 200) {
          console.log('Ошибка: запрос должен быть от 2 до 200 символов');
          continue;
        }
        const limitStr = (await ask(`Сколько результатов (1–${MAX_LIMIT}, Enter = 10): `)).trim();
        const limit = limitStr === '' ? 10 : Number(limitStr);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
          console.log(`Ошибка: limit должен быть от 1 до ${MAX_LIMIT}`);
          continue;
        }

        const sizeInput = (
          await ask('Размерности (Драббл, Мини, Миди, Макси; Enter — все): ')
        ).trim();
        const requestedSizes = sizeInput
          ? sizeInput
              .split(/[;,]/)
              .map((value) => value.trim())
              .filter(Boolean)
          : [];
        const invalidCategories = requestedSizes.filter(
          (category) =>
            !SIZE_CATEGORIES.some((allowed) => normalizeText(allowed) === normalizeText(category)),
        );
        if (invalidCategories.length > 0) {
          console.log(`Ошибка: неизвестная размерность: ${invalidCategories.join(', ')}`);
          continue;
        }
        const sizeCategories = requestedSizes.map((category) =>
          SIZE_CATEGORIES.find((allowed) => normalizeText(allowed) === normalizeText(category)),
        );

        const tagInput = (
          await ask('Метки через запятую (должны совпасть все; Enter — без фильтра): ')
        ).trim();
        const tags = tagInput
          ? tagInput
              .split(/[;,]/)
              .map((value) => value.trim())
              .filter(Boolean)
          : [];

        try {
          const items = await search(query, 1, limit, { sizeCategories, tags });
          if (items.length === 0) {
            console.log(
              sizeCategories.length || tags.length
                ? 'Ничего не найдено по заданным фильтрам.'
                : 'Ничего не найдено.',
            );
            continue;
          }

          if (!SKIP_PREVIEW && items.length > 0) {
            console.log(
              `\nЗагружаю превью для ${items.length} фанфиков (это может занять время)...`,
            );
            await fetchPreviews(items);
          }

          console.log(`\n=== Результаты (${items.length}) ===`);
          items.forEach((item, i) => printFic(item, i + 1));

          const pickStr = (await ask('\nНомер для подробностей (Enter — назад): ')).trim();
          if (pickStr !== '') {
            const idx = Number(pickStr);
            if (!Number.isInteger(idx) || idx < 1 || idx > items.length) {
              console.log('Неверный номер.');
              continue;
            }
            const chosen = items[idx - 1];
            if (chosen.preview !== undefined || chosen.genre !== undefined) {
              console.log('\n=== Подробности ===');
              printFic(chosen);
            } else {
              console.log(`\nЗагружаю подробности для ${chosen.id}...`);
              const details = await ficDetails(`/readfic/${chosen.id}`);
              printFic(details);
            }
          }
        } catch (err) {
          console.log(`Ошибка: ${err.message}`);
        }
        continue;
      }

      if (choice === '2') {
        try {
          const fic = await randomFic();
          printFic(fic);
        } catch (err) {
          console.log(`Ошибка: ${err.message}`);
        }
        continue;
      }

      console.log('Неизвестная команда.');
    }
  } finally {
    rl.close();
    await shutdown();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});